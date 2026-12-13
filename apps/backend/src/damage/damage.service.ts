// Phase E — damage, missing items and repair.
//
// Three rules shape everything in here.
//
// 1. **The ledger is the inventory's, not this module's.** A report never writes to
//    `inventory_items` or `inventory_movements` itself; finishing a repair calls `StockService`,
//    in the same transaction, so the arithmetic, the pool lock and the movement rows stay in the
//    one place Phase C put them.
// 2. **Money is `booking_charges`, which already exists.** A report may produce a charge; the
//    charge is `proposed` and nobody is debited. There is no second money table here.
// 3. **Nothing is ever rewritten.** Evidence and history are append-only, and the database refuses
//    an UPDATE or a DELETE on either (see the migration). Every change to a report leaves a row
//    behind saying who made it.
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { StockService } from '../inventory/stock.service';
import { notify } from '../notifications/notify';
import { depositHeldSql } from '../bookings/cash.service';
import { answeredCountCharge, supersedeCountCharge } from '../bookings/line-charges';
import type { SignedUpload } from '../media/cloudinary.service';

export const REPORT_KINDS = ['damage', 'missing'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const DAMAGE_CATEGORIES = [
  'broken', 'torn', 'stained', 'burnt', 'scratched', 'part_missing', 'water_damage', 'soiled', 'lost', 'not_returned', 'other',
] as const;
export type DamageCategory = (typeof DAMAGE_CATEGORIES)[number];

export const REPORT_STATUSES = ['open', 'under_review', 'agreed', 'disputed', 'escalated', 'resolved', 'withdrawn'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const REPAIR_STATUSES = ['not_required', 'requested', 'in_progress', 'repaired', 'written_off'] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

export const RESPONSIBLE_PARTIES = ['undetermined', 'customer', 'vendor', 'driver', 'shared', 'no_fault'] as const;
export type ResponsibleParty = (typeof RESPONSIBLE_PARTIES)[number];

export const CONDITIONS = ['new', 'good', 'used', 'needs_repair'] as const;

/** A report still being argued about. Resolved and withdrawn ones are history. */
const LIVE: ReportStatus[] = ['open', 'under_review', 'agreed', 'disputed', 'escalated'];
const PAGE = 25;
const MAX_PAGE = 100;
const MAX_PHOTOS = 10;

const bad = (code: string, message: string, details?: Record<string, unknown>, status = HttpStatus.BAD_REQUEST) =>
  new AppError(code, message, status, details);
const notFound = () => new AppError('REPORT_NOT_FOUND', 'Report not found.', HttpStatus.NOT_FOUND);

export interface OpenInput {
  lineId: string;
  kind: ReportKind;
  qty: number;
  category: DamageCategory;
  description: string;
  conditionBefore?: string | null;
  conditionAfter?: string | null;
  estimatedCostPaise?: number;
  photos?: SignedUpload[];
  note?: string;
}

interface ReportRow {
  id: string;
  booking_id: string;
  vendor_id: string;
  vendor_user_id: string;
  customer_id: string;
  booking_line_id: string;
  inventory_item_id: string | null;
  kind: ReportKind;
  qty: number;
  status: ReportStatus;
  repair_status: RepairStatus;
  charge_id: string | null;
}

/** Who is asking. Exactly one of these is set, and it decides what they may see and do. */
export interface Who {
  vendorUserId?: string;
  customerId?: string;
  adminId?: string;
}

const COLUMNS = `r.id, r.booking_id AS "bookingId", r.booking_line_id AS "lineId", r.inventory_item_id AS "itemId",
  r.kind, r.qty, r.category, r.description, r.condition_before AS "conditionBefore", r.condition_after AS "conditionAfter",
  r.estimated_cost_paise AS "estimatedCostPaise", r.actual_cost_paise AS "actualCostPaise",
  r.expected_qty AS "expectedQty", r.returned_qty AS "returnedQty",
  r.responsible_party AS "responsibleParty", r.resolution,
  r.repair_status AS "repairStatus", r.repaired_at AS "repairedAt",
  r.status, r.charge_id AS "chargeId", r.created_at AS "createdAt", r.updated_at AS "updatedAt", r.resolved_at AS "resolvedAt",
  l.item_snapshot->>'name' AS "itemName", l.item_snapshot->>'unit' AS "unit",
  l.dispatched_qty AS "dispatchedQty", l.damaged_qty AS "countedDamaged", l.missing_qty AS "countedMissing",
  l.dispatch_condition AS "dispatchCondition", l.dispatch_note AS "dispatchNote"`;

const JOINS = `JOIN booking_lines l ON l.id = r.booking_line_id
  JOIN bookings b ON b.id = r.booking_id
  JOIN vendors v ON v.id = r.vendor_id`;

@Injectable()
export class DamageService {
  constructor(
    private readonly db: Db,
    private readonly stock: StockService,
    private readonly cloudinary: CloudinaryService,
    // Finishing a repair puts units back; that is the inventory's job, not this module's.
  ) {}

  // ---------- opening a report ----------

  /**
   * A vendor opens a report against one line of a counted return.
   *
   * The guard worth reading is the one against **reporting the same units twice**. A line that came
   * back with three broken chairs can carry one report for three or three reports for one — what it
   * cannot carry is four. Without this a vendor could open a report per glance at the pile and
   * charge for nine chairs that were never broken, and each charge would look perfectly ordinary on
   * its own.
   */
  async open(vendorUserId: string, bookingId: string, body: OpenInput) {
    const id = await this.db.tx(async (client) => {
      const b = await this.db.one<{ id: string; vendor_id: string; customer_id: string; fulfilment: string }>(
        client,
        `SELECT b.id, b.vendor_id, b.customer_id, b.fulfilment
           FROM bookings b JOIN vendors v ON v.id = b.vendor_id
          WHERE b.id = $1 AND v.user_id = $2 AND b.booking_type = 'rental' FOR UPDATE OF b`,
        [bookingId, vendorUserId],
      );
      if (!b) throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);

      const line = await this.db.one<{
        id: string; inventory_item_id: string; dispatched_qty: number; returned_qty: number;
        damaged_qty: number; missing_qty: number; dispatch_condition: string | null; name: string;
      }>(
        client,
        `SELECT l.id, l.inventory_item_id, l.dispatched_qty, l.returned_qty, l.damaged_qty, l.missing_qty,
                l.dispatch_condition, l.item_snapshot->>'name' AS name
           FROM booking_lines l WHERE l.id = $1 AND l.booking_id = $2 FOR UPDATE`,
        [body.lineId, bookingId],
      );
      if (!line) throw bad('VALIDATION', 'That item is not part of this booking.', { field: 'lineId' });

      // A report describes what the return actually found. Counting it first is what makes the
      // ceiling below mean anything.
      const counted = body.kind === 'damage' ? line.damaged_qty : line.missing_qty;
      if (counted <= 0) {
        throw bad('NOTHING_COUNTED',
          body.kind === 'damage'
            ? `${line.name}: the return recorded nothing damaged. Count the return first.`
            : `${line.name}: the return recorded nothing missing. Count the return first.`,
          { lineId: line.id, kind: body.kind });
      }

      const already = await this.db.one<{ n: number }>(
        client,
        `SELECT COALESCE(sum(qty), 0)::int AS n FROM damage_reports
          WHERE booking_line_id = $1 AND kind = $2 AND status <> 'withdrawn'`,
        [line.id, body.kind],
      );
      const left = counted - already!.n;
      if (body.qty > left) {
        throw bad('ALREADY_REPORTED',
          left <= 0
            ? `${line.name}: all ${counted} are already on a report.`
            : `${line.name}: only ${left} of the ${counted} counted are left to report.`,
          { lineId: line.id, counted, alreadyReported: already!.n, remaining: Math.max(0, left) },
          HttpStatus.CONFLICT);
      }

      const photos = this.cloudinary.evidencePhotoIds(b.vendor_id, body.photos, MAX_PHOTOS);
      const missing = body.kind === 'missing';

      const row = await this.db.one<{ id: string }>(
        client,
        `INSERT INTO damage_reports
           (booking_id, vendor_id, booking_line_id, inventory_item_id, kind, qty, category, description,
            condition_before, condition_after, estimated_cost_paise, expected_qty, returned_qty, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [
          b.id, b.vendor_id, line.id, line.inventory_item_id, body.kind, body.qty, body.category,
          body.description.trim(),
          // The "before" defaults to what was written down at dispatch, which is the whole reason
          // that column exists. A vendor may override it; they may not silently lose it.
          body.conditionBefore ?? line.dispatch_condition,
          body.conditionAfter ?? (missing ? null : 'needs_repair'),
          body.estimatedCostPaise ?? 0,
          missing ? line.dispatched_qty : null,
          missing ? line.returned_qty : null,
          vendorUserId,
        ],
      );

      for (const photo of photos) {
        await this.addEvidence(client, row!.id, { role: 'after', photoId: photo, uploadedBy: vendorUserId, role2: 'vendor' });
      }
      await this.log(client, row!.id, 'opened', vendorUserId, 'vendor', body.note ?? null, {
        kind: body.kind, qty: body.qty, category: body.category,
      });

      await notify(client, b.customer_id, 'damage_reported', {
        en: {
          title: missing ? 'An item was not returned' : 'Damage reported',
          body: `${line.name}: ${body.qty} ${missing ? 'not returned' : 'reported damaged'}. Open the booking to see the photos and reply.`,
        },
        hi: {
          title: missing ? 'सामान वापस नहीं आया' : 'नुक़सान दर्ज हुआ',
          body: `${line.name}: ${body.qty} ${missing ? 'वापस नहीं आया' : 'टूटा बताया गया'}। बुकिंग खोलकर फ़ोटो देखें और जवाब दें।`,
        },
      }, { bookingId: b.id, reportId: row!.id }, 'customer');

      return row!.id;
    });
    return this.get(id, { vendorUserId });
  }

  // ---------- reading ----------

  /** One report with its evidence and its whole history, for whoever is entitled to see it. */
  async get(reportId: string, who: Who) {
    const r = await this.db.one<Record<string, unknown>>(
      this.db,
      `SELECT ${COLUMNS}, cu.name AS "customerName", v.business_name AS "vendorName"
         FROM damage_reports r ${JOINS} JOIN users cu ON cu.id = b.customer_id
        WHERE r.id = $1
          AND ($2::uuid IS NULL OR v.user_id = $2)
          AND ($3::uuid IS NULL OR b.customer_id = $3)`,
      [reportId, who.vendorUserId ?? null, who.customerId ?? null],
    );
    if (!r) throw notFound();
    const [evidence, events] = await Promise.all([this.evidenceOf(reportId), this.historyOf(reportId)]);
    return { ...r, evidence, history: events };
  }

  /** Every report on one booking. The customer's copy is the same — they are a party to it. */
  async forBooking(bookingId: string, who: Who) {
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS} FROM damage_reports r ${JOINS}
        WHERE r.booking_id = $1
          AND ($2::uuid IS NULL OR v.user_id = $2)
          AND ($3::uuid IS NULL OR b.customer_id = $3)
        ORDER BY r.created_at`,
      [bookingId, who.vendorUserId ?? null, who.customerId ?? null],
    );
    return { items: rows };
  }

  /** A vendor's queue, or an admin's. Paged, because a busy yard accumulates these. */
  async list(who: Who, opts: { status?: ReportStatus; statuses?: ReportStatus[]; open?: boolean; limit?: number; offset?: number } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? PAGE, 1), MAX_PAGE);
    const offset = Math.max(opts.offset ?? 0, 0);
    const wanted = opts.status ? [opts.status] : opts.statuses?.length ? opts.statuses : null;
    const where = `($1::uuid IS NULL OR v.user_id = $1)
      AND ($2::text[] IS NULL OR r.status = ANY($2::text[]))
      AND ($3::boolean IS NOT TRUE OR r.status = ANY($4::text[]))`;
    const params = [who.vendorUserId ?? null, wanted, opts.open ?? false, LIVE];
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS}, cu.name AS "customerName", v.business_name AS "vendorName"
         FROM damage_reports r ${JOINS} JOIN users cu ON cu.id = b.customer_id
        WHERE ${where} ORDER BY r.created_at DESC LIMIT $5 OFFSET $6`,
      [...params, limit + 1, offset],
    );
    const total = await this.db.one<{ n: number }>(
      this.db,
      `SELECT count(*)::int AS n FROM damage_reports r ${JOINS} WHERE ${where}`,
      params,
    );
    return { items: rows.slice(0, limit), hasMore: rows.length > limit, total: total!.n };
  }

  private async evidenceOf(reportId: string) {
    const { rows } = await this.db.query(
      `SELECT id, role, photo_id AS "photoId", note, uploaded_role AS "uploadedRole", created_at AS "createdAt"
         FROM damage_evidence WHERE report_id = $1 ORDER BY created_at, id`,
      [reportId],
    );
    return rows;
  }

  private async historyOf(reportId: string) {
    const { rows } = await this.db.query(
      `SELECT e.id, e.event, e.actor_role AS "actorRole", e.note, e.data, e.created_at AS "createdAt",
              u.name AS "actorName"
         FROM damage_report_events e LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.report_id = $1 ORDER BY e.id`,
      [reportId],
    );
    return rows;
  }

  // ---------- changing one ----------

  /**
   * Locks the report and confirms the caller is entitled to it.
   *
   * Ownership is part of the lock rather than a question asked before it, for the same reason Phase C
   * gave: there is then no window between "may I?" and "then do it". A report belonging to someone
   * else is a 404, the same answer as one that does not exist.
   */
  private async lock(client: Queryable, reportId: string, who: Who): Promise<ReportRow> {
    const r = await this.db.one<ReportRow>(
      client,
      `SELECT r.id, r.booking_id, r.vendor_id, v.user_id AS vendor_user_id, b.customer_id,
              r.booking_line_id, r.inventory_item_id, r.kind, r.qty, r.status, r.repair_status, r.charge_id
         FROM damage_reports r
         JOIN bookings b ON b.id = r.booking_id
         JOIN vendors v ON v.id = r.vendor_id
        WHERE r.id = $1
          AND ($2::uuid IS NULL OR v.user_id = $2)
          AND ($3::uuid IS NULL OR b.customer_id = $3)
        FOR UPDATE OF r`,
      [reportId, who.vendorUserId ?? null, who.customerId ?? null],
    );
    if (!r) throw notFound();
    return r;
  }

  /** A finished report is history; it does not take new comments, evidence or decisions. */
  private live(r: ReportRow, action: string) {
    if (!LIVE.includes(r.status)) {
      throw bad('REPORT_CLOSED', `This report is ${r.status === 'withdrawn' ? 'withdrawn' : 'resolved'} and cannot be ${action}.`,
        { status: r.status }, HttpStatus.CONFLICT);
    }
  }

  /** The vendor corrects what they wrote: the description, the category, the costs. */
  async update(vendorUserId: string, reportId: string, body: {
    description?: string; category?: DamageCategory; estimatedCostPaise?: number; actualCostPaise?: number;
    conditionBefore?: string | null; conditionAfter?: string | null;
  }) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, { vendorUserId });
      this.live(r, 'changed');
      const sets: string[] = [];
      const params: unknown[] = [reportId];
      const set = (col: string, value: unknown) => { params.push(value); sets.push(`${col} = $${params.length}`); };
      if (body.description !== undefined) set('description', body.description.trim());
      if (body.category !== undefined) set('category', body.category);
      if (body.estimatedCostPaise !== undefined) set('estimated_cost_paise', body.estimatedCostPaise);
      if (body.actualCostPaise !== undefined) set('actual_cost_paise', body.actualCostPaise);
      if (body.conditionBefore !== undefined) set('condition_before', body.conditionBefore);
      if (body.conditionAfter !== undefined) set('condition_after', body.conditionAfter);
      if (!sets.length) return;
      await client.query(`UPDATE damage_reports SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
      // The old values are not lost: the history says what changed, and to what.
      await this.log(client, reportId, body.estimatedCostPaise !== undefined || body.actualCostPaise !== undefined ? 'cost_changed' : 'status_changed',
        vendorUserId, 'vendor', null, body as Record<string, unknown>);
    });
    return this.get(reportId, { vendorUserId });
  }

  /** The vendor decides this is not worth pursuing. The report stays, marked withdrawn. */
  async withdraw(vendorUserId: string, reportId: string, note?: string) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, { vendorUserId });
      this.live(r, 'withdrawn');
      await client.query(`UPDATE damage_reports SET status = 'withdrawn', updated_at = now() WHERE id = $1`, [reportId]);
      // The charge it raised goes with it; a withdrawn claim must not keep asking for money.
      if (r.charge_id) {
        await client.query(`UPDATE booking_charges SET status = 'waived', decided_by = $2, decided_at = now(), decision_note = $3
                             WHERE id = $1 AND status IN ('proposed', 'disputed')`,
          [r.charge_id, vendorUserId, note?.trim() || 'Report withdrawn']);
      }
      await this.log(client, reportId, 'withdrawn', vendorUserId, 'vendor', note ?? null, {});
    });
    return this.get(reportId, { vendorUserId });
  }

  // ---------- evidence and comments (STEP 7) ----------

  /**
   * Either party adds a photo or a statement.
   *
   * The customer's photos are checked against **their own** upload folder and the vendor's against
   * theirs, so neither can point the report at a file that is not theirs. Nothing is replaced: this
   * only ever inserts, and the database refuses an update to the table at all.
   */
  async addEvidenceFrom(who: Who & { userId: string; role: 'vendor' | 'customer' | 'admin' }, reportId: string,
                        body: { role?: 'before' | 'after' | 'support'; photos?: SignedUpload[]; note?: string }) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, who);
      this.live(r, 'added to');
      const ids = who.role === 'customer'
        ? this.cloudinary.customerEvidenceIds(who.userId, body.photos, MAX_PHOTOS)
        : this.cloudinary.evidencePhotoIds(r.vendor_id, body.photos, MAX_PHOTOS);
      const note = body.note?.trim() || null;
      if (!ids.length && !note) throw bad('VALIDATION', 'Add a photo or write something.', { field: 'photos' });
      // Each photo is its own row; a written statement is one more. The note rides on the first
      // photo when there is one, so "here is the receipt, and here is what it was for" is one
      // piece of evidence rather than two that have to be read together.
      for (let i = 0; i < ids.length; i += 1) {
        await this.addEvidence(client, reportId, {
          role: body.role ?? 'support', photoId: ids[i], note: i === 0 ? note ?? undefined : undefined,
          uploadedBy: who.userId, role2: who.role,
        });
      }
      if (!ids.length && note) {
        await this.addEvidence(client, reportId, { role: body.role ?? 'support', photoId: null, note, uploadedBy: who.userId, role2: who.role });
      }
      await this.log(client, reportId, 'evidence_added', who.userId, who.role, note, { photos: ids.length });
    });
    return this.get(reportId, who);
  }

  async comment(who: Who & { userId: string; role: 'vendor' | 'customer' | 'admin' }, reportId: string, note: string) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, who);
      this.live(r, 'commented on');
      await this.log(client, reportId, 'comment', who.userId, who.role, note.trim(), {});
      // An admin writing on an escalated report *is* taking it up; making them press a second
      // button to say so would leave the queue lying about what nobody has looked at yet.
      if (who.role === 'admin' && r.status === 'escalated') {
        await client.query(`UPDATE damage_reports SET status = 'under_review', updated_at = now() WHERE id = $1`, [reportId]);
        await this.log(client, reportId, 'status_changed', who.userId, 'admin', null, { status: 'under_review' });
      }
    });
    return this.get(reportId, who);
  }

  /**
   * The customer accepts the finding or disputes it.
   *
   * This moves the **report**. It deliberately does not touch the charge: the customer answers a
   * charge through the route that already exists for charges, and a report that merely says
   * "disputed" has not taken anybody's money either way.
   */
  async respond(customerId: string, reportId: string, decision: 'accept' | 'dispute', note?: string) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, { customerId });
      this.live(r, 'answered');
      const status = decision === 'accept' ? 'agreed' : 'disputed';
      await client.query(`UPDATE damage_reports SET status = $2, updated_at = now() WHERE id = $1`, [reportId, status]);
      await this.log(client, reportId, 'status_changed', customerId, 'customer', note ?? null, { decision, status });
      await notify(client, r.vendor_user_id, decision === 'accept' ? 'damage_agreed' : 'damage_disputed', {
        en: { title: decision === 'accept' ? 'Damage report accepted' : 'Damage report disputed', body: note?.trim() || 'Open the booking to see the report.' },
        hi: { title: decision === 'accept' ? 'नुक़सान की रिपोर्ट मानी गई' : 'नुक़सान की रिपोर्ट पर आपत्ति', body: note?.trim() || 'रिपोर्ट देखने के लिए बुकिंग खोलें।' },
      }, { bookingId: r.booking_id, reportId }, 'partner');
    });
    return this.get(reportId, { customerId });
  }

  /** Either party can send it to an admin. Escalating twice is not an error; it is the same state. */
  async escalate(who: Who & { userId: string; role: 'vendor' | 'customer' }, reportId: string, note?: string) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, who);
      this.live(r, 'escalated');
      await client.query(`UPDATE damage_reports SET status = 'escalated', updated_at = now() WHERE id = $1`, [reportId]);
      await this.log(client, reportId, 'escalated', who.userId, who.role, note ?? null, {});
    });
    return this.get(reportId, who);
  }

  /**
   * An admin takes an escalated report up: `escalated → under_review`.
   *
   * `under_review` was in `REPORT_STATUSES` from the first migration and nothing ever set it, so
   * the queue could not tell a report nobody had opened yet from one somebody was already working
   * through — which is the whole question a queue exists to answer. It is deliberately not a
   * decision: nothing moves, no charge changes, and the report is still `LIVE`.
   *
   * Taking up a report twice is not an error; it is the same state, the same answer as escalating
   * twice. Only an escalated or already-reviewed report can be taken up — an admin does not reach
   * past the two parties into a report they are still settling between them.
   */
  async takeUp(adminId: string, reportId: string, note?: string) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, {});
      this.live(r, 'reviewed');
      if (r.status !== 'escalated' && r.status !== 'under_review') {
        throw bad('REPORT_NOT_ESCALATED', 'This report has not been escalated to the EventSeva team.',
          { status: r.status }, HttpStatus.CONFLICT);
      }
      if (r.status === 'under_review') return;
      await client.query(`UPDATE damage_reports SET status = 'under_review', updated_at = now() WHERE id = $1`, [reportId]);
      await this.log(client, reportId, 'status_changed', adminId, 'admin', note ?? null, { status: 'under_review' });
      // Both parties asked for a decision; being told it is being looked at is the first half of
      // the answer, and the silence between escalating and deciding is where support tickets come
      // from.
      for (const [userId, app] of [[r.customer_id, 'customer'], [r.vendor_user_id, 'partner']] as const) {
        await notify(client, userId, 'damage_under_review', {
          en: { title: 'EventSeva is reviewing the damage report', body: 'Someone from the team has taken it up. You will be told what they decide.' },
          hi: { title: 'EventSeva नुक़सान की रिपोर्ट देख रहा है', body: 'टीम ने इसे देखना शुरू कर दिया है। फ़ैसला होते ही आपको बताया जाएगा।' },
        }, { bookingId: r.booking_id, reportId }, app);
      }
    });
    return this.get(reportId, {});
  }

  // ---------- repair (STEP 6) ----------

  /**
   * Moves a repair along, and on the last step puts the units back.
   *
   * `repaired` is the only transition that touches stock, and it does so through `StockService` **in
   * this transaction** — so a report that says "repaired" and a yard that still counts the chairs as
   * broken cannot come apart. Damaged and maintenance stock stay out of the bookable pool the whole
   * time, because Phase C's arithmetic is what decides that and this never bypasses it.
   */
  async setRepair(vendorUserId: string, reportId: string, body: { status: RepairStatus; expensePaise?: number; note?: string }) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, { vendorUserId });
      this.live(r, 'repaired');
      if (r.kind !== 'damage') throw bad('REPAIR_KIND', 'Only damaged items are repaired; a missing one is not there to mend.', { kind: r.kind });
      if (r.repair_status === 'repaired' || r.repair_status === 'written_off') {
        throw bad('REPAIR_DONE', 'This repair is already finished.', { repairStatus: r.repair_status }, HttpStatus.CONFLICT);
      }
      if (body.status === 'repaired' || body.status === 'written_off') {
        if (!r.inventory_item_id) throw bad('ITEM_GONE', 'The item this report is about no longer exists.', undefined, HttpStatus.CONFLICT);
        // `repair` moves units damaged → available; `write_off` takes them out of the yard for good.
        // Both are ordinary stock actions with their own ledger rows, and both refuse to move more
        // than the damaged bucket holds.
        await this.stock.moveIn(client, r.vendor_id, r.inventory_item_id, {
          action: body.status === 'repaired' ? 'repair' : 'write_off',
          qty: r.qty,
          note: body.note?.trim() || `Damage report ${reportId.slice(0, 8)}`,
        }, vendorUserId);
      }
      await client.query(
        `UPDATE damage_reports
            SET repair_status = $2,
                repaired_at = CASE WHEN $2 = 'repaired' THEN now() ELSE repaired_at END,
                actual_cost_paise = COALESCE($3, actual_cost_paise),
                updated_at = now()
          WHERE id = $1`,
        [reportId, body.status, body.expensePaise ?? null],
      );
      await this.log(client, reportId, 'repair_changed', vendorUserId, 'vendor', body.note ?? null, {
        repairStatus: body.status, expensePaise: body.expensePaise ?? null,
      });
    });
    return this.get(reportId, { vendorUserId });
  }

  // ---------- money (STEP 8) ----------

  /**
   * Turns a report into a charge the customer can accept or dispute.
   *
   * Three things this deliberately is not:
   *
   * - **Not automatic.** A report never raises a charge by existing. A vendor asks for one, and the
   *   charge is `proposed` — the same status, the same table and the same answer flow the return
   *   count already uses. Nobody is debited and no gateway is involved; `booking_charges` is the
   *   auditable record STEP 8 asks for and it was already here.
   * - **Not unbounded.** The ceiling is the per-unit damage or missing price agreed *in the booking*,
   *   which is the same rule `FulfilmentService.recordReturn` applies. A vendor may charge less
   *   than the agreed rate. They may not invent a number after the event.
   * - **Not repeatable.** One report raises at most one charge, so the same broken chair cannot be
   *   billed twice by opening the money twice. Together with the ceiling on reports per line, that
   *   is what "avoid duplicate damage charges" means here.
   */
  async raiseCharge(vendorUserId: string, reportId: string, body: { amountPaise?: number; note?: string }) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, { vendorUserId });
      this.live(r, 'charged');
      if (r.charge_id) throw bad('CHARGE_EXISTS', 'This report already has a charge on the booking.', { chargeId: r.charge_id }, HttpStatus.CONFLICT);

      const line = await this.db.one<{ damage_paise: number; missing_paise: number; name: string }>(
        client,
        `SELECT l.damage_paise, COALESCE(NULLIF(l.missing_paise, 0), l.damage_paise) AS missing_paise,
                l.item_snapshot->>'name' AS name
           FROM booking_lines l WHERE l.id = $1`,
        [r.booking_line_id],
      );
      const rate = r.kind === 'missing' ? line!.missing_paise : line!.damage_paise;
      const listed = rate * r.qty;
      if (listed <= 0) throw bad('NO_RATE', 'This item has no damage rate agreed in the booking, so nothing can be charged for it.', { lineId: r.booking_line_id });

      const amount = body.amountPaise ?? listed;
      if (amount <= 0) throw bad('VALIDATION', 'A charge has to be more than nothing.', { field: 'amountPaise' });
      if (amount > listed) {
        throw bad('CHARGE_TOO_HIGH', `At most ${listed} paise by the rates agreed in this booking.`, { maxPaise: listed, field: 'amountPaise' });
      }

      /**
       * The other path billed this line too, and this is where the two are reconciled.
       *
       * `FulfilmentService.recordReturn` bills the counted return at the same agreed rates the
       * moment the count is taken. A report opened afterwards is about *the same units* — the
       * ceiling above is the per-unit rate agreed in the booking times the report's quantity, which
       * is a slice of what the count already charged. Left alone, three broken chairs would carry
       * two charges, each perfectly ordinary on its own, and the customer would be asked for the
       * money twice.
       *
       * A report supersedes the count rather than adding to it: this charge carries the evidence,
       * the argument and the decision trail, so it is the one that should stand. The count's charge
       * is reduced by exactly what this one asks for, and waived when nothing of it is left.
       *
       * A count charge the customer has **already answered** is not quietly rewritten — accepting
       * ₹1,700 and then finding it silently become ₹800 is worse than being refused. In that case
       * the report is told to go through the charge that already exists.
       */
      const answered = await answeredCountCharge(client, r.booking_line_id);
      if (answered) {
        throw bad('ALREADY_CHARGED',
          `The counted return already charged this item ${answered.amountPaise} paise and the customer has answered it. Settle that charge; do not raise a second one.`,
          { lineId: r.booking_line_id, chargeId: answered.id, status: answered.status },
          HttpStatus.CONFLICT);
      }

      // Whether a deposit is being held decides `from_deposit`, exactly as the return count decides
      // it. The sum itself is the cash service's — payments and cash receipts both count toward it,
      // and writing that out again here would be the second version that drifts.
      const deposit = await this.db.one<{ n: number }>(
        client,
        `SELECT ${depositHeldSql('$1')} AS n`,
        [r.booking_id],
      );
      const charge = await this.db.one<{ id: string }>(
        client,
        `INSERT INTO booking_charges (booking_id, booking_line_id, kind, description, qty, amount_paise, from_deposit, evidence_ids, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          r.booking_id, r.booking_line_id, r.kind, `${line!.name}: ${r.qty} ${r.kind === 'missing' ? 'not returned' : 'damaged'}${body.note?.trim() ? ` — ${body.note.trim()}` : ''}`,
          r.qty, amount, (deposit?.n ?? 0) > 0,
          // The photos already on the report are the charge's evidence; they are not copied into a
          // second place, only pointed at.
          await this.photoIdsOf(client, reportId), vendorUserId,
        ],
      );
      await client.query(`UPDATE damage_reports SET charge_id = $2, updated_at = now() WHERE id = $1`, [reportId, charge!.id]);

      // …and the count's charge for this line gives way by exactly this much. The history says so,
      // because a charge that shrank for a reason nobody recorded is the kind of thing a customer
      // rings up about.
      const gaveWay = await supersedeCountCharge(client, r.booking_line_id, amount, vendorUserId, reportId);
      await this.log(client, reportId, 'cost_changed', vendorUserId, 'vendor', body.note ?? null, {
        chargeId: charge!.id, amountPaise: amount, ...(gaveWay.reducedPaise ? { supersededPaise: gaveWay.reducedPaise, supersededCharges: gaveWay.charges } : {}),
      });
    });
    return this.get(reportId, { vendorUserId });
  }

  private async photoIdsOf(client: Queryable, reportId: string): Promise<string[]> {
    const { rows } = await client.query<{ photo_id: string }>(
      `SELECT photo_id FROM damage_evidence WHERE report_id = $1 AND photo_id IS NOT NULL ORDER BY created_at`,
      [reportId],
    );
    return rows.map((r) => r.photo_id);
  }

  // ---------- responsibility and resolution (STEP 5) ----------

  /**
   * Says who is answerable, and closes the report.
   *
   * There is no code path anywhere that sets this to `customer` on its own. A missing item starts
   * `undetermined` and stays there until a person — the vendor, or an admin when it is argued about
   * — says otherwise and writes down why.
   */
  async resolve(who: Who & { userId: string; role: 'vendor' | 'admin' }, reportId: string,
                body: { responsibleParty: ResponsibleParty; resolution: string; actualCostPaise?: number }) {
    await this.db.tx(async (client) => {
      const r = await this.lock(client, reportId, who.role === 'admin' ? {} : { vendorUserId: who.userId });
      this.live(r, 'resolved');
      // A vendor may settle their own report, but once it is with an admin it is the admin's to close.
      if (who.role === 'vendor' && (r.status === 'escalated' || r.status === 'under_review')) {
        throw bad('REPORT_ESCALATED', 'This report is with the EventSeva team. They will decide it.', { status: r.status }, HttpStatus.CONFLICT);
      }
      await client.query(
        `UPDATE damage_reports SET responsible_party = $2, resolution = $3, status = 'resolved', resolved_at = now(),
                actual_cost_paise = COALESCE($4, actual_cost_paise), updated_at = now()
          WHERE id = $1`,
        [reportId, body.responsibleParty, body.resolution.trim(), body.actualCostPaise ?? null],
      );
      await this.log(client, reportId, 'responsibility_set', who.userId, who.role, body.resolution.trim(), {
        responsibleParty: body.responsibleParty,
      });
      await this.log(client, reportId, 'resolved', who.userId, who.role, null, { responsibleParty: body.responsibleParty });

      /**
       * STEP 8, and the line it draws: when nobody decided the customer was answerable, the charge
       * this report raised stops asking. Nothing is debited either way — `booking_charges` has never
       * taken money by itself — but a charge left `proposed` against a customer who was found not
       * responsible would go on counting against them in every total that reads it.
       */
      if (r.charge_id && body.responsibleParty !== 'customer' && body.responsibleParty !== 'shared') {
        await client.query(
          `UPDATE booking_charges SET status = 'waived', decided_by = $2, decided_at = now(), decision_note = $3
            WHERE id = $1 AND status IN ('proposed', 'disputed')`,
          [r.charge_id, who.userId, `Damage report resolved: ${body.responsibleParty}`],
        );
      }
      await notify(client, r.customer_id, 'damage_resolved', {
        en: { title: 'Damage report closed', body: body.resolution.trim().slice(0, 160) },
        hi: { title: 'नुक़सान की रिपोर्ट बंद हुई', body: body.resolution.trim().slice(0, 160) },
      }, { bookingId: r.booking_id, reportId }, 'customer');
    });
    return this.get(reportId, who.role === 'admin' ? {} : { vendorUserId: who.userId });
  }

  // ---------- helpers ----------

  private async addEvidence(client: Queryable, reportId: string,
                            e: { role: string; photoId: string | null; note?: string; uploadedBy: string; role2: string }) {
    await client.query(
      `INSERT INTO damage_evidence (report_id, role, photo_id, note, uploaded_by, uploaded_role)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [reportId, e.role, e.photoId, e.note ?? null, e.uploadedBy, e.role2],
    );
  }

  private async log(client: Queryable, reportId: string, event: string, actorId: string | null,
                    actorRole: string, note: string | null, data: Record<string, unknown>) {
    await client.query(
      `INSERT INTO damage_report_events (report_id, event, actor_id, actor_role, note, data) VALUES ($1,$2,$3,$4,$5,$6)`,
      [reportId, event, actorId, actorRole, note?.trim() || null, data],
    );
  }
}
