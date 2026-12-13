/**
 * Phase D — getting the stock from the yard to the venue and back.
 *
 * A **run** is one trip: out with the order, or back for the empties. It carries the window, the
 * address as it was given to the driver, who is driving, and how far the trip has got:
 *
 *     scheduled → assigned → dispatched → out_for_delivery → delivered
 *                                                         ↘ failed
 *
 * Nothing here moves stock. The rental fulfilment steps already do that, with the locking and the
 * five-number arithmetic Phase C tightened, so a run **drives those steps** rather than writing a
 * second set of quantity updates that could disagree with them. A run is the paperwork around the
 * trip; `FulfilmentService` is still the only thing that touches an item's numbers.
 *
 * The customer's OTP is `HandoverCodes`, unchanged: six random digits, stored only as a keyed hash,
 * valid 30 minutes, five wrong tries, single-use, compared with `timingSafeEqual`, and never
 * returned to anyone but the customer. Phase D did not write a second one.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { holdResource, Unavailable } from '../engine/reservations';
import { notify } from '../notifications/notify';
import { FulfilmentService, type LineQty, type ReturnLine, type StepActor, type StepBody } from '../inventory/fulfilment.service';

export const RUN_KINDS = ['delivery', 'pickup'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const RUN_STATUSES = ['scheduled', 'assigned', 'dispatched', 'out_for_delivery', 'delivered', 'failed', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Statuses a run can still be worked on from; the rest are finished one way or another. */
const LIVE: RunStatus[] = ['scheduled', 'assigned', 'dispatched', 'out_for_delivery'];
const PAGE = 25;
const MAX_PAGE = 100;
/** Nobody plans a lorry a year out, and a typo of "2027" should be refused rather than scheduled. */
const MAX_AHEAD_DAYS = 400;
const MAX_STAFF = 10;

const bad = (code: string, message: string, details?: Record<string, unknown>, status = HttpStatus.BAD_REQUEST) => new AppError(code, message, status, details);
const notFound = () => new AppError('RUN_NOT_FOUND', 'Delivery not found.', HttpStatus.NOT_FOUND);

/**
 * Accounts are stored as `+91XXXXXXXXXX`; a driver dials ten digits. The run keeps the dialling
 * form, which is also the only form its CHECK constraint accepts.
 */
const local = (phone: string | null) => (phone ? phone.replace(/\D/g, '').slice(-10) || null : null);

export interface RunInput {
  kind: RunKind;
  windowFrom: Date;
  windowTo: Date;
  address?: string;
  landmark?: string | null;
  lat?: number | null;
  lng?: number | null;
  contactName?: string | null;
  contactPhone?: string | null;
  instructions?: string | null;
  driverId?: string | null;
  vehicleId?: string | null;
  staffIds?: string[];
}

export interface Run {
  id: string;
  booking_id: string;
  vendor_id: string;
  vendor_user_id: string;
  customer_id: string;
  kind: RunKind;
  status: RunStatus;
  window_from: Date;
  window_to: Date;
  address: string;
  driver_id: string | null;
  driver_user_id: string | null;
  attempt: number;
  booking_status: string;
  fulfilment: string;
}

/** What the apps read. The driver's view trims it further — see `forDriver`. */
const RUN_COLUMNS = `d.id, d.booking_id AS "bookingId", d.kind, d.status, d.attempt,
  d.window_from AS "windowFrom", d.window_to AS "windowTo",
  d.address, d.landmark, d.lat, d.lng, d.contact_name AS "contactName", d.contact_phone AS "contactPhone", d.instructions,
  d.assigned_at AS "assignedAt", d.dispatched_at AS "dispatchedAt", d.started_at AS "startedAt",
  d.completed_at AS "completedAt", d.failure_reason AS "failureReason", d.created_at AS "createdAt",
  CASE WHEN d.driver_id IS NULL THEN NULL ELSE json_build_object('id', dr.id, 'name', dr.name, 'phone', du.phone, 'hasLogin', dr.user_id IS NOT NULL) END AS driver,
  CASE WHEN d.vehicle_id IS NULL THEN NULL ELSE json_build_object('id', ve.id, 'name', ve.name) END AS vehicle,
  COALESCE((SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.name)
              FROM resources s WHERE s.id = ANY(d.staff_ids)), '[]') AS staff`;

const RUN_JOINS = `LEFT JOIN resources dr ON dr.id = d.driver_id
  LEFT JOIN users du ON du.id = dr.user_id
  LEFT JOIN resources ve ON ve.id = d.vehicle_id`;

@Injectable()
export class DeliveryService {
  constructor(
    private readonly db: Db,
    private readonly fulfilment: FulfilmentService,
  ) {}

  // ---------- finding a run, and deciding who may touch it ----------

  /**
   * The run, locked, for someone allowed to act on it.
   *
   * A vendor reaches their own runs. A driver reaches only runs they are **currently assigned to**:
   * the assignment is part of the WHERE, so there is no window between asking and acting, and a
   * driver taken off a job stops being able to touch it the moment the reassignment commits.
   *
   * Both come back 404 rather than 403 when they do not match, so neither learns that a run they
   * cannot reach exists at all.
   */
  private async lock(q: Queryable, runId: string, who: { vendorUserId?: string; driverUserId?: string }): Promise<Run> {
    const r = await this.db.one<Run>(
      q,
      `SELECT d.id, d.booking_id, d.vendor_id, d.kind, d.status, d.window_from, d.window_to, d.address, d.driver_id, d.attempt,
              v.user_id AS vendor_user_id, b.customer_id, b.status::text AS booking_status, b.fulfilment,
              dr.user_id AS driver_user_id
         FROM delivery_runs d
         JOIN vendors v ON v.id = d.vendor_id
         JOIN bookings b ON b.id = d.booking_id
         LEFT JOIN resources dr ON dr.id = d.driver_id
        WHERE d.id = $1
          AND ($2::uuid IS NULL OR v.user_id = $2)
          AND ($3::uuid IS NULL OR (dr.user_id = $3 AND d.status = ANY($4::text[])))
        FOR UPDATE OF d`,
      [runId, who.vendorUserId ?? null, who.driverUserId ?? null, LIVE],
    );
    if (!r) throw notFound();
    return r;
  }

  private async vendorOf(userId: string): Promise<{ id: string }> {
    const v = await this.db.one<{ id: string }>(this.db, 'SELECT id FROM vendors WHERE user_id = $1', [userId]);
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'Create your business profile first.', HttpStatus.NOT_FOUND);
    return v;
  }

  /** How a run acts on the booking: always as the vendor, recorded as whoever actually did it. */
  private actor(run: Run, actorId: string): StepActor {
    return { vendorUserId: run.vendor_user_id, actorId };
  }

  // ---------- scheduling (STEP 2) ----------

  /**
   * Plans a trip for a confirmed rental.
   *
   * The address is **copied** from the event rather than joined to it. A customer who edits their
   * venue the morning after the lorry was loaded must not silently redirect a driver who is already
   * holding a printed address; the vendor reschedules, which tells everyone.
   *
   * Only one live run of each kind per booking, and the database holds that rather than this method:
   * `delivery_runs_one_live` is a unique index, so two vendor screens pressing "schedule" at the
   * same moment produce one run and one 409.
   */
  async schedule(vendorUserId: string, bookingId: string, body: RunInput) {
    this.checkWindow(body);
    const id = await this.db.tx(async (client) => {
      const b = await this.db.one<{
        id: string; customer_id: string; vendor_id: string; status: string; booking_type: string; fulfilment: string;
        starts_at: Date | null; ends_at: Date | null; venue_address: string | null; venue_landmark: string | null;
        venue_lat: string | null; venue_lng: string | null; customer_name: string | null; customer_phone: string;
      }>(
        client,
        `SELECT b.id, b.customer_id, b.vendor_id, b.status::text AS status, b.booking_type, b.fulfilment, b.starts_at, b.ends_at,
                e.venue_address, e.venue_landmark, e.venue_lat, e.venue_lng, u.name AS customer_name, u.phone AS customer_phone
           FROM bookings b
           JOIN vendors v ON v.id = b.vendor_id
           JOIN events e ON e.id = b.event_id
           JOIN users u ON u.id = b.customer_id
          WHERE b.id = $1 AND v.user_id = $2
          FOR UPDATE OF b`,
        [bookingId, vendorUserId],
      );
      if (!b || b.booking_type !== 'rental') throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);
      if (b.status !== 'confirmed') throw bad('BOOKING_BAD_STATUS', 'Only a confirmed booking can be scheduled for delivery.', { status: b.status }, HttpStatus.CONFLICT);
      if (['closed'].includes(b.fulfilment)) throw bad('FULFILMENT_BAD_STEP', 'This booking is already finished.', { fulfilment: b.fulfilment }, HttpStatus.CONFLICT);

      const address = (body.address ?? b.venue_address ?? '').trim();
      if (address.length < 5) throw bad('ADDRESS_REQUIRED', 'Give the delivery address — the event has none saved.', { field: 'address' });

      const driver = body.driverId ? await this.driverResource(client, b.vendor_id, body.driverId) : null;
      const vehicle = body.vehicleId ? await this.resource(client, b.vendor_id, body.vehicleId, 'vehicle') : null;
      const staffIds = await this.staffResources(client, b.vendor_id, body.staffIds);

      let runId: string;
      try {
        runId = (await this.db.one<{ id: string }>(
          client,
          `INSERT INTO delivery_runs (booking_id, vendor_id, kind, status, window_from, window_to, address, landmark, lat, lng,
                                      contact_name, contact_phone, instructions, driver_id, vehicle_id, staff_ids, assigned_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING id`,
          [b.id, b.vendor_id, body.kind, driver ? 'assigned' : 'scheduled', body.windowFrom, body.windowTo, address,
            body.landmark?.trim() || b.venue_landmark || null, body.lat ?? b.venue_lat, body.lng ?? b.venue_lng,
            body.contactName?.trim() || b.customer_name, body.contactPhone?.trim() || local(b.customer_phone),
            body.instructions?.trim() || null, driver?.id ?? null, vehicle?.id ?? null, staffIds ?? [], driver ? new Date() : null, vendorUserId],
        ))!.id;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw bad('RUN_EXISTS', body.kind === 'delivery' ? 'This booking already has a delivery planned.' : 'This booking already has a pickup planned.',
            undefined, HttpStatus.CONFLICT);
        }
        throw err;
      }
      if (driver) await this.holdDriver(client, runId, b.vendor_id, b.id, driver, body.windowFrom, body.windowTo);

      await this.tell(client, b.customer_id, body.kind === 'delivery' ? 'delivery_scheduled' : 'pickup_scheduled', {
        en: { title: body.kind === 'delivery' ? 'Delivery planned' : 'Pickup planned', body: `${this.when(body.windowFrom, body.windowTo, 'en')}. You will get a code to give the driver.` },
        hi: { title: body.kind === 'delivery' ? 'डिलीवरी तय हुई' : 'सामान वापसी तय हुई', body: `${this.when(body.windowFrom, body.windowTo, 'hi')}। ड्राइवर को देने के लिए आपको एक कोड मिलेगा।` },
      }, { bookingId: b.id, runId });
      if (driver?.user_id) await this.tellDriver(client, driver.user_id, 'driver_assigned', body.kind, body.windowFrom, body.windowTo, b.id, runId);
      return runId;
    });
    return this.get(id, { vendorUserId });
  }

  /**
   * Changes a planned trip: the window, where it is going, what to tell the driver, or who is on it.
   *
   * The customer hears about it only when something they would notice changed — the window or the
   * address. Re-saving the same instructions must not put a push notification on their phone.
   */
  async update(vendorUserId: string, runId: string, body: Partial<RunInput>) {
    await this.db.tx(async (client) => {
      const run = await this.lock(client, runId, { vendorUserId });
      if (!LIVE.includes(run.status)) throw bad('RUN_FINISHED', 'This trip is already finished.', { status: run.status }, HttpStatus.CONFLICT);
      if (['dispatched', 'out_for_delivery'].includes(run.status) && (body.windowFrom || body.windowTo)) {
        throw bad('RUN_UNDERWAY', 'The lorry has already left; the time cannot be changed now.', { status: run.status }, HttpStatus.CONFLICT);
      }
      const from = body.windowFrom ?? run.window_from;
      const to = body.windowTo ?? run.window_to;
      if (body.windowFrom || body.windowTo) this.checkWindow({ windowFrom: from, windowTo: to });

      const driver = body.driverId === undefined ? null : body.driverId === null ? null : await this.driverResource(client, run.vendor_id, body.driverId);
      const clearingDriver = body.driverId === null;
      const vehicle = body.vehicleId ? await this.resource(client, run.vendor_id, body.vehicleId, 'vehicle') : null;
      const staffIds = body.staffIds === undefined ? null : await this.staffResources(client, run.vendor_id, body.staffIds);
      if (clearingDriver && run.status !== 'assigned') {
        throw bad('RUN_UNDERWAY', 'The trip has already started; take it off the driver by failing it instead.', { status: run.status }, HttpStatus.CONFLICT);
      }

      const address = body.address === undefined ? run.address : body.address.trim();
      if (address.length < 5) throw bad('ADDRESS_REQUIRED', 'The delivery address is too short.', { field: 'address' });
      const movedTime = from.getTime() !== run.window_from.getTime() || to.getTime() !== run.window_to.getTime();
      const movedPlace = address !== run.address;

      await client.query(
        `UPDATE delivery_runs SET
            window_from = $2, window_to = $3, address = $4,
            landmark = CASE WHEN $5 THEN $6 ELSE landmark END,
            lat = CASE WHEN $7 THEN $8 ELSE lat END,
            lng = CASE WHEN $7 THEN $9 ELSE lng END,
            contact_name = CASE WHEN $10 THEN $11 ELSE contact_name END,
            contact_phone = CASE WHEN $12 THEN $13 ELSE contact_phone END,
            instructions = CASE WHEN $14 THEN $15 ELSE instructions END,
            driver_id = CASE WHEN $16 THEN $17 ELSE driver_id END,
            vehicle_id = CASE WHEN $18 THEN $19 ELSE vehicle_id END,
            staff_ids = COALESCE($20, staff_ids),
            status = CASE WHEN $16 THEN (CASE WHEN $17::uuid IS NULL THEN 'scheduled' ELSE 'assigned' END) ELSE status END,
            assigned_at = CASE WHEN $16 AND $17::uuid IS NOT NULL THEN now() WHEN $16 THEN NULL ELSE assigned_at END,
            updated_at = now()
          WHERE id = $1`,
        [runId, from, to, address,
          body.landmark !== undefined, body.landmark?.trim() || null,
          body.lat !== undefined, body.lat ?? null, body.lng ?? null,
          body.contactName !== undefined, body.contactName?.trim() || null,
          body.contactPhone !== undefined, body.contactPhone?.trim() || null,
          body.instructions !== undefined, body.instructions?.trim() || null,
          body.driverId !== undefined, driver?.id ?? null,
          body.vehicleId !== undefined, vehicle?.id ?? null,
          staffIds],
      );

      // The driver's hold follows the driver and the window: a trip moved to a time its driver is
      // already busy is refused here rather than discovered on the day.
      if (body.driverId !== undefined || movedTime) {
        await this.releaseDriver(client, runId);
        const keep = body.driverId !== undefined ? driver : run.driver_id ? await this.driverResource(client, run.vendor_id, run.driver_id) : null;
        if (keep) await this.holdDriver(client, runId, run.vendor_id, run.booking_id, keep, from, to);
      }

      if (movedTime || movedPlace) {
        await this.tell(client, run.customer_id, 'delivery_rescheduled', {
          en: { title: run.kind === 'delivery' ? 'Delivery time changed' : 'Pickup time changed', body: `${this.when(from, to, 'en')}${movedPlace ? `, at ${address}` : ''}.` },
          hi: { title: run.kind === 'delivery' ? 'डिलीवरी का समय बदला' : 'वापसी का समय बदला', body: `${this.when(from, to, 'hi')}${movedPlace ? `, पता: ${address}` : ''}।` },
        }, { bookingId: run.booking_id, runId });
      }
      if (driver?.user_id && driver.id !== run.driver_id) {
        await this.tellDriver(client, driver.user_id, 'driver_assigned', run.kind, from, to, run.booking_id, runId);
      }
    });
    return this.get(runId, { vendorUserId });
  }

  /** Puts a driver (and optionally a vehicle and helpers) on a planned trip. */
  async assign(vendorUserId: string, runId: string, body: { driverId: string; vehicleId?: string | null; staffIds?: string[] }) {
    return this.update(vendorUserId, runId, { driverId: body.driverId, vehicleId: body.vehicleId, staffIds: body.staffIds });
  }

  /** Calls the trip off. The stock never left, so there is nothing to undo but the driver's day. */
  async cancel(vendorUserId: string, runId: string) {
    await this.db.tx(async (client) => {
      const run = await this.lock(client, runId, { vendorUserId });
      if (['dispatched', 'out_for_delivery'].includes(run.status)) {
        throw bad('RUN_UNDERWAY', 'The lorry has already left. Record what happened instead of cancelling.', { status: run.status }, HttpStatus.CONFLICT);
      }
      if (!LIVE.includes(run.status)) throw bad('RUN_FINISHED', 'This trip is already finished.', { status: run.status }, HttpStatus.CONFLICT);
      await client.query(`UPDATE delivery_runs SET status = 'cancelled', updated_at = now() WHERE id = $1`, [runId]);
      await this.releaseDriver(client, runId);
      await this.tell(client, run.customer_id, 'delivery_cancelled', {
        en: { title: run.kind === 'delivery' ? 'Delivery called off' : 'Pickup called off', body: 'The vendor will tell you a new time.' },
        hi: { title: run.kind === 'delivery' ? 'डिलीवरी रद्द' : 'वापसी रद्द', body: 'वेंडर आपको नया समय बताएगा।' },
      }, { bookingId: run.booking_id, runId });
    });
  }

  // ---------- the trip itself (STEPS 4, 5, 6) ----------

  /**
   * The lorry leaves. Quantities are checked against the booking and the yard by
   * `FulfilmentService.dispatch` — the same code, the same locks and the same movement rows a vendor
   * dispatching by hand goes through, so a driver's dispatch and a vendor's cannot drift apart.
   */
  async dispatch(actorId: string, runId: string, who: { vendorUserId?: string; driverUserId?: string }, lines: LineQty[], body: StepBody) {
    const run = await this.loadFor(runId, who);
    if (run.kind !== 'delivery') throw bad('RUN_KIND', 'Only a delivery is dispatched; a pickup starts when the driver sets off.', { kind: run.kind });
    this.expect(run, ['assigned'], 'dispatch');
    await this.fulfilment.dispatch(this.actor(run, actorId), run.booking_id, lines, body);
    await this.db.query(`UPDATE delivery_runs SET status = 'dispatched', dispatched_at = now(), updated_at = now() WHERE id = $1`, [runId]);
    // `FulfilmentService.dispatch` has already told the customer their items are on the way; saying
    // it twice from here is exactly the duplicate this phase was asked to avoid.
    return this.get(runId, who);
  }

  /** On the road. The customer is told now, because now is when they need their code ready. */
  async start(actorId: string, runId: string, who: { vendorUserId?: string; driverUserId?: string }) {
    await this.db.tx(async (client) => {
      const run = await this.lock(client, runId, who);
      this.expect(run, run.kind === 'delivery' ? ['dispatched'] : ['assigned'], 'set off');
      await client.query(`UPDATE delivery_runs SET status = 'out_for_delivery', started_at = now(), updated_at = now() WHERE id = $1`, [runId]);
      await this.tell(client, run.customer_id, run.kind === 'delivery' ? 'delivery_out' : 'pickup_out', {
        en: { title: run.kind === 'delivery' ? 'On the way to you' : 'Coming to collect', body: 'Open your booking to get the code for the driver.' },
        hi: { title: run.kind === 'delivery' ? 'आपके पास आ रहे हैं' : 'सामान लेने आ रहे हैं', body: 'ड्राइवर को देने के लिए बुकिंग खोलकर कोड लें।' },
      }, { bookingId: run.booking_id, runId });
      await client.query(`INSERT INTO booking_events (booking_id, event, actor_id, data) VALUES ($1, $2, $3, $4)`, [
        run.booking_id, run.kind === 'delivery' ? 'out_for_delivery' : 'out_for_pickup', actorId, { runId },
      ]);
    });
    return this.get(runId, who);
  }

  /**
   * At the gate: the customer reads out their code and the goods change hands.
   *
   * The code is checked by `HandoverCodes` inside the fulfilment step. A delivery records what was
   * handed over; a pickup counts what came back, damage and all.
   */
  async complete(actorId: string, runId: string, who: { vendorUserId?: string; driverUserId?: string },
                 body: StepBody & { lines?: LineQty[]; returnLines?: ReturnLine[] }) {
    const run = await this.loadFor(runId, who);
    this.expect(run, ['out_for_delivery', 'dispatched'], 'confirm');
    if (run.kind === 'delivery') {
      if (!body.lines?.length) throw bad('VALIDATION', 'Say how many of each item were handed over.', { field: 'lines' });
      await this.fulfilment.deliver(this.actor(run, actorId), run.booking_id, body.lines, body);
    } else {
      if (!body.returnLines?.length) throw bad('VALIDATION', 'Count every item that was dispatched.', { field: 'returnLines' });
      await this.fulfilment.recordReturn(this.actor(run, actorId), run.booking_id, body.returnLines, body);
    }
    await this.db.query(`UPDATE delivery_runs SET status = 'delivered', completed_at = now(), updated_at = now() WHERE id = $1`, [runId]);
    // The fulfilment step has already told the customer the items arrived, or that the return was
    // counted. The run adds nothing the customer has not just been sent.
    //
    // `finished` because the run has just left the live set: without it a driver would confirm a
    // delivery and be handed a 404 for the thing they had completed a millisecond earlier.
    return this.get(runId, { ...who, finished: true });
  }

  /**
   * The trip did not work: nobody at the venue, a breakdown, a refused delivery.
   *
   * A failed run is **finished**, not paused: it steps out of the way of the unique index so the
   * vendor can plan another one, and that other one is a new row carrying `attempt + 1`. Editing a
   * failure back into life would lose the fact that a lorry went out and came back full.
   */
  async fail(actorId: string, runId: string, who: { vendorUserId?: string; driverUserId?: string }, reason: string) {
    const why = reason.trim();
    if (why.length < 3) throw bad('VALIDATION', 'Say what went wrong.', { field: 'reason' });
    await this.db.tx(async (client) => {
      const run = await this.lock(client, runId, who);
      if (!LIVE.includes(run.status)) throw bad('RUN_FINISHED', 'This trip is already finished.', { status: run.status }, HttpStatus.CONFLICT);
      await client.query(`UPDATE delivery_runs SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1`, [runId, why]);
      await this.releaseDriver(client, runId);
      await client.query(`INSERT INTO booking_events (booking_id, event, actor_id, data) VALUES ($1, $2, $3, $4)`, [
        run.booking_id, run.kind === 'delivery' ? 'delivery_failed' : 'pickup_failed', actorId, { runId, reason: why },
      ]);
      await this.tell(client, run.customer_id, 'delivery_failed', {
        en: { title: run.kind === 'delivery' ? 'Delivery could not be completed' : 'Pickup could not be completed', body: `${why}. The vendor will arrange another time.` },
        hi: { title: run.kind === 'delivery' ? 'डिलीवरी पूरी नहीं हो सकी' : 'सामान वापसी पूरी नहीं हो सकी', body: `${why}। वेंडर दूसरा समय तय करेगा।` },
      }, { bookingId: run.booking_id, runId });
      await this.tellVendor(client, run, why);
    });
    return this.get(runId, { vendorUserId: who.vendorUserId, driverUserId: who.driverUserId, finished: true });
  }

  /** Plans another attempt after a failure, carrying the count forward. */
  async retry(vendorUserId: string, runId: string, body: RunInput) {
    const prev = await this.db.one<{ attempt: number; booking_id: string; kind: RunKind; status: RunStatus }>(
      this.db,
      `SELECT d.attempt, d.booking_id, d.kind, d.status FROM delivery_runs d JOIN vendors v ON v.id = d.vendor_id WHERE d.id = $1 AND v.user_id = $2`,
      [runId, vendorUserId],
    );
    if (!prev) throw notFound();
    if (prev.status !== 'failed') throw bad('RUN_NOT_FAILED', 'Only a failed trip is tried again; change this one instead.', { status: prev.status }, HttpStatus.CONFLICT);
    const run = await this.schedule(vendorUserId, prev.booking_id, { ...body, kind: prev.kind });
    await this.db.query('UPDATE delivery_runs SET attempt = $2 WHERE id = $1', [run.id, Math.min(prev.attempt + 1, 20)]);
    return this.get(run.id as string, { vendorUserId });
  }

  // ---------- reading ----------

  /** One run. The driver's copy carries only what getting to the gate needs — see `forDriver`. */
  async get(runId: string, who: { vendorUserId?: string; driverUserId?: string; customerId?: string; finished?: boolean }) {
    const r = await this.db.one<Record<string, unknown>>(
      this.db,
      `SELECT ${RUN_COLUMNS}, b.customer_id AS "customerId", cu.name AS "customerName", cu.phone AS "customerPhone",
              v.business_name AS "vendorName"
         FROM delivery_runs d
         JOIN vendors v ON v.id = d.vendor_id
         JOIN bookings b ON b.id = d.booking_id
         JOIN users cu ON cu.id = b.customer_id
         ${RUN_JOINS}
        WHERE d.id = $1
          AND ($2::uuid IS NULL OR v.user_id = $2)
          AND ($3::uuid IS NULL OR (dr.user_id = $3 AND ($5::boolean OR d.status = ANY($6::text[]))))
          AND ($4::uuid IS NULL OR b.customer_id = $4)`,
      [runId, who.vendorUserId ?? null, who.driverUserId ?? null, who.customerId ?? null, who.finished ?? false, LIVE],
    );
    if (!r) throw notFound();
    if (who.driverUserId) return { ...this.forDriver(r), lines: await this.manifest(r.bookingId as string) };
    if (who.customerId) return this.forCustomer(r);
    return r;
  }

  /**
   * What the driver is carrying: the items on this booking, how many were booked, and how many have
   * actually left the yard.
   *
   * A driver is the one person who has to type quantities at `dispatch` and at a pickup's count, and
   * until this existed they had no way to learn a line's id — the route worked, but only for a caller
   * who already knew what to send. It is on the **detail** read only, never on the task list: one
   * extra query when a driver opens a stop, rather than one per row of a list they are scrolling.
   *
   * Deliberately four fields. Not the prices, not the deposit, not what the customer paid — a driver
   * carrying chairs has no business with the money, and the vendor's copy is where that lives.
   */
  private async manifest(bookingId: string) {
    const { rows } = await this.db.query(
      `SELECT l.id, l.item_snapshot->>'name' AS name, l.item_snapshot->>'unit' AS unit,
              l.qty, l.dispatched_qty AS "dispatchedQty"
         FROM booking_lines l WHERE l.booking_id = $1 ORDER BY l.item_snapshot->>'name'`,
      [bookingId],
    );
    return rows;
  }

  /** A vendor's schedule, newest window first, paged. */
  async list(vendorUserId: string, opts: { kind?: RunKind; status?: RunStatus; from?: Date; to?: Date; limit?: number; offset?: number } = {}) {
    const vendor = await this.vendorOf(vendorUserId);
    const limit = Math.min(Math.max(opts.limit ?? PAGE, 1), MAX_PAGE);
    const offset = Math.max(opts.offset ?? 0, 0);
    const where = `d.vendor_id = $1
      AND ($2::text IS NULL OR d.kind = $2) AND ($3::text IS NULL OR d.status = $3)
      AND ($4::timestamptz IS NULL OR d.window_to >= $4) AND ($5::timestamptz IS NULL OR d.window_from <= $5)`;
    const params = [vendor.id, opts.kind ?? null, opts.status ?? null, opts.from ?? null, opts.to ?? null];
    const { rows } = await this.db.query(
      `SELECT ${RUN_COLUMNS}, cu.name AS "customerName", cu.phone AS "customerPhone"
         FROM delivery_runs d JOIN bookings b ON b.id = d.booking_id JOIN users cu ON cu.id = b.customer_id ${RUN_JOINS}
        WHERE ${where} ORDER BY d.window_from DESC, d.id DESC LIMIT $6 OFFSET $7`,
      [...params, limit + 1, offset],
    );
    const total = await this.db.one<{ n: number }>(this.db, `SELECT count(*)::int AS n FROM delivery_runs d WHERE ${where}`, params);
    return { items: rows.slice(0, limit), hasMore: rows.length > limit, total: total!.n };
  }

  /** Every trip planned for one booking, including the ones that failed. */
  async forBooking(bookingId: string, who: { vendorUserId?: string; customerId?: string }) {
    const { rows } = await this.db.query(
      `SELECT ${RUN_COLUMNS}
         FROM delivery_runs d JOIN vendors v ON v.id = d.vendor_id JOIN bookings b ON b.id = d.booking_id ${RUN_JOINS}
        WHERE d.booking_id = $1 AND ($2::uuid IS NULL OR v.user_id = $2) AND ($3::uuid IS NULL OR b.customer_id = $3)
        ORDER BY d.created_at`,
      [bookingId, who.vendorUserId ?? null, who.customerId ?? null],
    );
    return { items: who.customerId ? rows.map((r) => this.forCustomer(r)) : rows };
  }

  // ---------- the driver's own list (STEP 3) ----------

  /**
   * What this driver has to do, soonest first.
   *
   * Scoped by `resources.user_id`, so a driver sees their own stops and no one else's — not their
   * colleague's, and not another vendor's. A driver who works for two tent houses sees both, which
   * is the honest answer: it is one person with one phone and two employers.
   */
  async myTasks(userId: string, opts: { done?: boolean; limit?: number; offset?: number } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? PAGE, 1), MAX_PAGE);
    const offset = Math.max(opts.offset ?? 0, 0);
    const done = opts.done ?? false;
    const { rows } = await this.db.query(
      `SELECT ${RUN_COLUMNS}, cu.name AS "customerName", cu.phone AS "customerPhone", ve2.business_name AS "vendorName"
         FROM delivery_runs d
         JOIN resources own ON own.id = d.driver_id
         JOIN bookings b ON b.id = d.booking_id
         JOIN users cu ON cu.id = b.customer_id
         JOIN vendors ve2 ON ve2.id = d.vendor_id
         ${RUN_JOINS}
        WHERE own.user_id = $1 AND (CASE WHEN $2::boolean THEN d.status <> ALL($3::text[]) ELSE d.status = ANY($3::text[]) END)
        ORDER BY ${done ? 'd.window_from DESC' : 'd.window_from ASC'}, d.id LIMIT $4 OFFSET $5`,
      [userId, done, LIVE, limit + 1, offset],
    );
    return { items: rows.slice(0, limit).map((r) => this.forDriver(r)), hasMore: rows.length > limit };
  }

  /** Is this user a driver for anyone, and for whom? Used by the guard and by the app's home screen. */
  async driverProfile(userId: string) {
    const { rows } = await this.db.query(
      `SELECT r.id, r.name, r.status, r.verification, v.id AS "vendorId", v.business_name AS "vendorName",
              (SELECT count(*)::int FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = ANY($2::text[])) AS "openTasks",
              (SELECT count(*)::int FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = 'delivered') AS "completed"
         FROM resources r JOIN vendors v ON v.id = r.vendor_id
        WHERE r.user_id = $1 AND r.kind = 'driver' ORDER BY v.business_name`,
      [userId, LIVE],
    );
    return { items: rows, isDriver: rows.length > 0 };
  }

  // ---------- the vendor's drivers (STEP 3) ----------

  /**
   * The vendor's drivers, with enough beside each to pick one: whether they can open the app, what
   * they are on right now, and how much they have finished.
   */
  async drivers(vendorUserId: string) {
    const vendor = await this.vendorOf(vendorUserId);
    const { rows } = await this.db.query(
      `SELECT r.id, r.name, r.status, r.verification, r.attributes,
              u.phone, u.name AS "loginName", r.user_id IS NOT NULL AS "hasLogin",
              (SELECT count(*)::int FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = ANY($2::text[])) AS "openTasks",
              (SELECT count(*)::int FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = 'delivered') AS "completed",
              (SELECT count(*)::int FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = 'failed') AS "failed",
              (SELECT min(d.window_from) FROM delivery_runs d WHERE d.driver_id = r.id AND d.status = ANY($2::text[])) AS "nextAt"
         FROM resources r LEFT JOIN users u ON u.id = r.user_id
        WHERE r.vendor_id = $1 AND r.kind = 'driver' AND r.status <> 'inactive'
        ORDER BY r.name`,
      [vendor.id, LIVE],
    );
    return { items: rows };
  }

  /**
   * Gives a driver a login.
   *
   * The account is the phone number, exactly as it is for everyone else here — a driver who already
   * uses the Customer app to book a cousin's wedding keeps that account and gains a task list. The
   * row is created if the number has never logged in, because the alternative is a vendor who
   * cannot set a driver up until that driver happens to install the app.
   *
   * One phone to one driver row per vendor, held by a unique index: adding the same person twice
   * would split their task list in half.
   */
  async setDriverLogin(vendorUserId: string, driverId: string, phone: string) {
    const digits = phone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(digits)) throw bad('VALIDATION', 'Enter the driver’s 10-digit mobile number.', { field: 'phone' });
    const full = `+91${digits}`;
    await this.db.tx(async (client) => {
      const vendor = await this.vendorOf(vendorUserId);
      const d = await this.db.one<{ id: string; name: string; user_id: string | null }>(
        client,
        `SELECT id, name, user_id FROM resources WHERE id = $1 AND vendor_id = $2 AND kind = 'driver' AND status <> 'inactive' FOR UPDATE`,
        [driverId, vendor.id],
      );
      if (!d) throw bad('DRIVER_NOT_FOUND', 'Driver not found.', undefined, HttpStatus.NOT_FOUND);
      await client.query('INSERT INTO users (phone) VALUES ($1) ON CONFLICT (phone) DO NOTHING', [full]);
      const u = await this.db.one<{ id: string; is_blocked: boolean }>(client, 'SELECT id, is_blocked FROM users WHERE phone = $1', [full]);
      if (u!.is_blocked) throw bad('USER_BLOCKED', 'That account is blocked.', { field: 'phone' }, HttpStatus.FORBIDDEN);
      // A vendor cannot hand their own driver row to someone else's account by guessing a number:
      // the link is only ever made from the vendor's own driver list, and only one per vendor.
      try {
        await client.query('UPDATE resources SET user_id = $2, updated_at = now() WHERE id = $1', [driverId, u!.id]);
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw bad('DRIVER_EXISTS', 'That number is already one of your drivers.', { field: 'phone' }, HttpStatus.CONFLICT);
        throw err;
      }
      await notify(client, u!.id, 'driver_login_added', {
        en: { title: 'You can see your deliveries', body: 'Log in to the EventSeva Partner app with this number to see the trips you are given.' },
        hi: { title: 'अब अपनी डिलीवरी देख सकते हैं', body: 'इसी नंबर से EventSeva पार्टनर ऐप में लॉगिन करें और अपने काम देखें।' },
      }, { driverId }, 'partner');
    });
    return this.drivers(vendorUserId);
  }

  /** Takes the login away. The driver row, and everything they have already done, stays. */
  async clearDriverLogin(vendorUserId: string, driverId: string) {
    const vendor = await this.vendorOf(vendorUserId);
    const r = await this.db.query(
      `UPDATE resources SET user_id = NULL, updated_at = now() WHERE id = $1 AND vendor_id = $2 AND kind = 'driver'`,
      [driverId, vendor.id],
    );
    if (!r.rowCount) throw bad('DRIVER_NOT_FOUND', 'Driver not found.', undefined, HttpStatus.NOT_FOUND);
    return this.drivers(vendorUserId);
  }

  // ---------- what each side is allowed to see ----------

  /**
   * The driver's copy.
   *
   * A driver needs an address, a window, a name to ask for and a number to ring — and nothing else.
   * What the booking cost, what the deposit was, what the customer has paid and who else is working
   * today are none of their business, so none of it is selected into this shape rather than being
   * sent and hidden by a screen.
   *
   * The contact number is the one deliberate piece of personal information here, and it is the one
   * the job cannot be done without: a driver at the wrong gate with no number is a failed delivery.
   */
  private forDriver(r: Record<string, unknown>) {
    return {
      id: r.id,
      bookingId: r.bookingId,
      kind: r.kind,
      status: r.status,
      windowFrom: r.windowFrom,
      windowTo: r.windowTo,
      address: r.address,
      landmark: r.landmark,
      lat: r.lat,
      lng: r.lng,
      instructions: r.instructions,
      contactName: r.contactName ?? r.customerName,
      contactPhone: (r.contactPhone as string | null) ?? local(r.customerPhone as string | null),
      vendorName: r.vendorName,
      vehicle: r.vehicle,
      startedAt: r.startedAt,
      dispatchedAt: r.dispatchedAt,
      completedAt: r.completedAt,
      failureReason: r.failureReason,
      attempt: r.attempt,
    };
  }

  /** The customer's copy: when, who is coming, and how to reach them. Not the vendor's roster. */
  private forCustomer(r: Record<string, unknown>) {
    const driver = r.driver as { name: string; phone: string | null } | null;
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      windowFrom: r.windowFrom,
      windowTo: r.windowTo,
      address: r.address,
      landmark: r.landmark,
      instructions: r.instructions,
      driver: driver ? { name: driver.name, phone: local(driver.phone) } : null,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      failureReason: r.failureReason,
      attempt: r.attempt,
    };
  }

  // ---------- helpers ----------

  private checkWindow(body: { windowFrom: Date; windowTo: Date }) {
    if (!(body.windowTo > body.windowFrom)) throw bad('TIME_ORDER', 'The delivery window must end after it starts.', { field: 'windowTo' });
    if (body.windowTo.getTime() - body.windowFrom.getTime() > 24 * 3_600_000) throw bad('VALIDATION', 'A delivery window is at most a day long.', { field: 'windowTo' });
    if (body.windowFrom.getTime() > Date.now() + MAX_AHEAD_DAYS * 86_400_000) throw bad('VALIDATION', 'That date is too far ahead.', { field: 'windowFrom' });
  }

  private expect(run: Run, statuses: RunStatus[], action: string) {
    if (run.booking_status !== 'confirmed') {
      throw bad('BOOKING_BAD_STATUS', `This booking is ${run.booking_status}; you cannot ${action}.`, { status: run.booking_status }, HttpStatus.CONFLICT);
    }
    if (!statuses.includes(run.status)) throw bad('RUN_BAD_STEP', `You cannot ${action} at this step.`, { status: run.status }, HttpStatus.CONFLICT);
  }

  /** Reads a run for an actor without holding the row: the fulfilment step takes its own locks. */
  private async loadFor(runId: string, who: { vendorUserId?: string; driverUserId?: string }): Promise<Run> {
    return this.db.tx(async (client) => this.lock(client, runId, who));
  }

  private async resource(q: Queryable, vendorId: string, id: string, kind: string) {
    const r = await this.db.one<{ id: string; name: string; user_id: string | null }>(
      q,
      `SELECT id, name, user_id FROM resources WHERE id = $1 AND vendor_id = $2 AND kind = $3 AND status = 'active'`,
      [id, vendorId, kind],
    );
    if (!r) throw bad(`${kind.toUpperCase()}_NOT_FOUND`, `Choose one of your active ${kind}s.`, { field: `${kind}Id` });
    return r;
  }

  /**
   * A driver has to be approved before they can be put on a job — the same bar car trips already
   * apply. An unverified licence is exactly the thing a delivery should not be the first to notice.
   */
  private async driverResource(q: Queryable, vendorId: string, id: string) {
    const r = await this.db.one<{ id: string; name: string; user_id: string | null; verification: string }>(
      q,
      `SELECT id, name, user_id, verification FROM resources WHERE id = $1 AND vendor_id = $2 AND kind = 'driver' AND status = 'active'`,
      [id, vendorId],
    );
    if (!r) throw bad('DRIVER_NOT_FOUND', 'Choose one of your active drivers.', { field: 'driverId' });
    if (!['approved', 'not_required'].includes(r.verification)) {
      throw bad('DRIVER_NOT_APPROVED', `${r.name}'s papers are not approved yet.`, { field: 'driverId', verification: r.verification }, HttpStatus.CONFLICT);
    }
    return r;
  }

  private async staffResources(q: Queryable, vendorId: string, ids?: string[]) {
    if (!ids) return null;
    if (ids.length > MAX_STAFF) throw bad('VALIDATION', `Up to ${MAX_STAFF} helpers on a trip.`, { field: 'staffIds' });
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const { rows } = await q.query<{ id: string }>(
      `SELECT id FROM resources WHERE id = ANY($1::uuid[]) AND vendor_id = $2 AND kind = 'staff' AND status = 'active'`,
      [unique, vendorId],
    );
    if (rows.length !== unique.length) throw bad('STAFF_NOT_FOUND', 'One of the helpers is not on your active staff.', { field: 'staffIds' });
    return unique;
  }

  /**
   * Holds the driver for the window, through the booking engine's own exclusion constraint — the
   * same mechanism that stops a car being let twice. Two trips that overlap cannot share a driver,
   * and the database refuses it rather than a check that two requests could both pass.
   *
   * The hold is tagged with the run so reassigning one trip does not free the driver from another.
   */
  private async holdDriver(q: Queryable, runId: string, vendorId: string, bookingId: string, driver: { id: string; name: string }, from: Date, to: Date) {
    try {
      await holdResource(q, driver.id, driver.name, { bookingId, vendorId, from, until: to, status: 'active', expiresAt: null });
    } catch (err) {
      if (err instanceof Unavailable) throw bad('DRIVER_BUSY', `${driver.name} is already on another trip then.`, { field: 'driverId' }, HttpStatus.CONFLICT);
      throw err;
    }
    await q.query(
      `UPDATE reservations SET reason = $1 WHERE resource_id = $2 AND booking_id = $3 AND reason IS NULL AND status = 'active'`,
      [`run:${runId}`, driver.id, bookingId],
    );
  }

  private async releaseDriver(q: Queryable, runId: string) {
    await q.query(`UPDATE reservations SET status = 'released' WHERE reason = $1 AND status IN ('hold', 'active')`, [`run:${runId}`]);
  }

  private when(from: Date, to: Date, lang: 'en' | 'hi') {
    const fmt = (d: Date) => d.toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    const time = (d: Date) => d.toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
    return `${fmt(from)} – ${time(to)}`;
  }

  private async tell(q: Queryable, userId: string, kind: string, notice: Parameters<typeof notify>[3], data: Record<string, unknown>) {
    await notify(q, userId, kind, notice, data, 'customer');
  }

  private async tellDriver(q: Queryable, userId: string, kind: string, runKind: RunKind, from: Date, to: Date, bookingId: string, runId: string) {
    await notify(q, userId, kind, {
      en: { title: runKind === 'delivery' ? 'New delivery for you' : 'New pickup for you', body: this.when(from, to, 'en') },
      hi: { title: runKind === 'delivery' ? 'आपके लिए नई डिलीवरी' : 'आपके लिए नई वापसी', body: this.when(from, to, 'hi') },
    }, { bookingId, runId }, 'partner');
  }

  private async tellVendor(q: Queryable, run: Run, why: string) {
    await notify(q, run.vendor_user_id, 'delivery_failed', {
      en: { title: run.kind === 'delivery' ? 'Delivery failed' : 'Pickup failed', body: why },
      hi: { title: run.kind === 'delivery' ? 'डिलीवरी नहीं हो सकी' : 'वापसी नहीं हो सकी', body: why },
    }, { bookingId: run.booking_id, runId: run.id }, 'partner');
  }
}
