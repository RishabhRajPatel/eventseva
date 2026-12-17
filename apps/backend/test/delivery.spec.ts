// Phase D — delivery, dispatch and pickup: the trip from the yard to the venue and back, who is
// allowed to drive it, and the customer's code at the gate.
//
// Two things are checked everywhere in here. First, that a run never moves stock by itself: the
// rental fulfilment steps do that, so the five numbers Phase C made add up still do after a lorry
// has been out. Second, that a driver can reach exactly the trips they are on and nothing else —
// not another driver's, not another vendor's, and not the parts of a booking that are none of a
// driver's business.
import { todayIst } from '../src/bookings/booking.rules';
import { callerTracker } from '../src/common/caller-tracker';
import { StockService } from '../src/inventory/stock.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;

describe('delivery, dispatch and pickup', () => {
  let t: TestApp;
  let stock: StockService;
  let cityId: number;
  let vendorToken: string;
  let vendorId: string;
  let categories: { id: string; key: string | null }[];
  const DAY = inDays(10);
  const NEXT = inDays(11);
  /** The delivery window: the morning of the function. */
  const FROM = at(DAY, '08:00');
  const TO = at(DAY, '11:00');

  beforeAll(async () => {
    t = await createTestApp();
    stock = t.app.get(StockService);
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });
  const cat = (key: string) => categories.find((c) => c.key === key)!.id;

  const makeVendor = async (phone: string, name: string) => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    const tent = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'tent'`)).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: name, categoryId: tent, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [id]);
    return { token, id };
  };

  /** A driver on the vendor's books. Papers are approved the way an admin would approve them. */
  const makeDriver = async (name: string, last4: string, token = vendorToken) => {
    const d = (await as(token).post('/v1/partner/resources', {
      kind: 'driver', name, attributes: { licence_last4: last4, licence_expires: '2032-01-01' },
    }).expect(201)).body;
    await t.db.query(`UPDATE resources SET verification = 'approved' WHERE id = $1`, [d.id]);
    return d as { id: string; name: string };
  };

  /** Gives that driver a phone they can log in with, and logs them in. */
  const driverLogin = async (driverId: string, phone: string, token = vendorToken) => {
    await as(token).post(`/v1/partner/drivers/${driverId}/login`, { phone }).expect(200);
    return (await t.login(phone, 'partner')).body.accessToken as string;
  };

  beforeEach(async () => {
    await t.reset();
    ({ token: vendorToken, id: vendorId } = await makeVendor('9811111111', 'Shree Tent House'));
    categories = (await as(vendorToken).get('/v1/partner/item-categories').expect(200)).body.items;
  });

  const addItem = (body: object = {}) =>
    as(vendorToken).post('/v1/partner/inventory', {
      name: 'Plastic chair', categoryId: cat('furniture'), unit: 'piece', rentPaise: 1_000, totalQty: 100,
      depositPaise: 500, damagePaise: 30_000, ...body,
    });

  const customer = async (phone: string) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId,
      venueAddress: '14 Civil Lines, near the clock tower, Prayagraj', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    return { token, eventId: event.id as string };
  };

  const serviceId = async () => (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [vendorId])).id as string;

  /**
   * A confirmed rental for 20 chairs: requested → accepted → advance paid.
   *
   * Each call lists its own item. A vendor cannot have two items of the same name, so tests that
   * need two bookings need two kinds of chair — which is also how a tent house actually works.
   */
  let itemNo = 0;
  const booked = async (phone = '9833333333', qty = 20) => {
    const chair = (await addItem({ name: `Plastic chair ${++itemNo}` }).expect(201)).body;
    const c = await customer(phone);
    const id = (await as(c.token).post('/v1/engine-bookings', {
      eventId: c.eventId, serviceId: await serviceId(), startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'),
      lines: [{ itemId: chair.id, qty }],
    }).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    await as(c.token).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    const lineId = (await as(vendorToken).get(`/v1/partner/bookings/${id}/rental`).expect(200)).body.lines[0].id as string;
    return { bookingId: id, chair, customer: c, lineId, qty };
  };

  const plan = (bookingId: string, body: object = {}) =>
    as(vendorToken).post(`/v1/partner/bookings/${bookingId}/deliveries`, { kind: 'delivery', windowFrom: FROM, windowTo: TO, ...body });

  const run = async (id: string) => (await as(vendorToken).get(`/v1/partner/deliveries/${id}`).expect(200)).body;
  const code = async (token: string, bookingId: string) => (await as(token).get(`/v1/bookings/${bookingId}/handover-code`).expect(200)).body.code as string;
  const item = async (id: string, on = at(DAY, '12:00')) =>
    (await as(vendorToken).get(`/v1/partner/inventory/${id}?on=${encodeURIComponent(on)}`).expect(200)).body;

  /** Phase C's invariant, still true after a lorry has been out. */
  const consistent = async () => expect(await stock.inconsistent()).toEqual([]);

  // ---------- scheduling ----------

  describe('scheduling', () => {
    it('takes the venue from the event and copies it, so editing the event cannot move the lorry', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      expect(r).toMatchObject({
        kind: 'delivery',
        status: 'scheduled',
        address: '14 Civil Lines, near the clock tower, Prayagraj',
        attempt: 1,
      });

      // The customer moves the function. The run keeps the address the vendor planned against.
      await as(b.customer.token).patch(`/v1/events/${b.customer.eventId}`, { venueAddress: '2 Katra Road, Prayagraj' }).expect(200);
      expect((await run(r.id)).address).toBe('14 Civil Lines, near the clock tower, Prayagraj');
    });

    it('refuses a second live delivery for the same booking', async () => {
      const b = await booked();
      await plan(b.bookingId).expect(201);
      expect((await plan(b.bookingId).expect(409)).body.error.code).toBe('RUN_EXISTS');
      // A pickup is a different trip, so it is allowed alongside.
      await plan(b.bookingId, { kind: 'pickup', windowFrom: at(NEXT, '09:00'), windowTo: at(NEXT, '12:00') }).expect(201);
    });

    it('checks the window and the booking before it plans anything', async () => {
      const b = await booked();
      expect((await plan(b.bookingId, { windowTo: FROM }).expect(400)).body.error.code).toBe('TIME_ORDER');
      expect((await plan(b.bookingId, { windowFrom: at(inDays(500), '08:00'), windowTo: at(inDays(500), '11:00') }).expect(400)).body.error.field).toBe('windowFrom');
      // A booking the vendor has not been paid for is not ready to be driven anywhere. It is left
      // genuinely unpaid rather than forced there with an UPDATE — the booking's own state machine
      // refuses confirmed → accepted, which is the right answer and not what is being tested here.
      const chair = (await addItem({ name: 'Unpaid chair' }).expect(201)).body;
      const c = await customer('9844444444');
      const unpaid = (await as(c.token).post('/v1/engine-bookings', {
        eventId: c.eventId, serviceId: await serviceId(), startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'),
        lines: [{ itemId: chair.id, qty: 5 }],
      }).expect(201)).body.id as string;
      await as(vendorToken).post(`/v1/partner/bookings/${unpaid}/accept`).expect(200);
      expect((await plan(unpaid).expect(409)).body.error.code).toBe('BOOKING_BAD_STATUS');
    });

    it('reschedules, and tells the customer only when something they would notice changed', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      const before = await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'delivery_rescheduled'`, [await customerId(b.bookingId)]);

      // Instructions are for the driver; the customer does not need a push about them.
      await as(vendorToken).patch(`/v1/partner/deliveries/${r.id}`, { instructions: 'Ring the bell at the back gate' }).expect(200);
      expect((await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'delivery_rescheduled'`, [await customerId(b.bookingId)]))!.n).toBe(before!.n);

      // A new time is.
      const moved = (await as(vendorToken).patch(`/v1/partner/deliveries/${r.id}`, { windowFrom: at(DAY, '06:00'), windowTo: at(DAY, '09:00') }).expect(200)).body;
      expect(new Date(moved.windowFrom).toISOString()).toBe(new Date(at(DAY, '06:00')).toISOString());
      expect((await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'delivery_rescheduled'`, [await customerId(b.bookingId)]))!.n).toBe(before!.n + 1);
    });

    it('a cancelled trip frees the booking for another one', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      await as(vendorToken).del(`/v1/partner/deliveries/${r.id}`).expect(204);
      await plan(b.bookingId).expect(201);
      await consistent();
    });
  });

  const customerId = async (bookingId: string) =>
    (await t.db.one<{ customer_id: string }>(t.db, 'SELECT customer_id FROM bookings WHERE id = $1', [bookingId]))!.customer_id;

  // ---------- drivers ----------

  describe('driver assignment', () => {
    it('puts an approved driver on a trip and holds them for the window', async () => {
      const b = await booked();
      const ramesh = await makeDriver('Ramesh', '1111');
      const r = (await plan(b.bookingId).expect(201)).body;

      const assigned = (await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: ramesh.id }).expect(200)).body;
      expect(assigned).toMatchObject({ status: 'assigned', driver: { id: ramesh.id, name: 'Ramesh' } });
      expect(assigned.assignedAt).toBeTruthy();
    });

    it('will not put one driver on two trips that overlap', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const a = await booked('9833333333');
      const c = await booked('9844444444');
      const first = (await plan(a.bookingId).expect(201)).body;
      const second = (await plan(c.bookingId).expect(201)).body;

      await as(vendorToken).post(`/v1/partner/deliveries/${first.id}/driver`, { driverId: ramesh.id }).expect(200);
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${second.id}/driver`, { driverId: ramesh.id }).expect(409)).body.error.code).toBe('DRIVER_BUSY');

      // A window that does not overlap is fine — the same lorry, the same day, a later run.
      await as(vendorToken).patch(`/v1/partner/deliveries/${second.id}`, { windowFrom: at(DAY, '14:00'), windowTo: at(DAY, '17:00') }).expect(200);
      await as(vendorToken).post(`/v1/partner/deliveries/${second.id}/driver`, { driverId: ramesh.id }).expect(200);
    });

    it('refuses a driver whose papers are not approved, and another vendor\'s driver', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      const pending = (await as(vendorToken).post('/v1/partner/resources', {
        kind: 'driver', name: 'Not checked yet', attributes: { licence_last4: '9999', licence_expires: '2032-01-01' },
      }).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: pending.id }).expect(409)).body.error.code).toBe('DRIVER_NOT_APPROVED');

      const rival = await makeVendor('9855555555', 'Rival Tent House');
      const theirs = await makeDriver('Their driver', '7777', rival.token);
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: theirs.id }).expect(400)).body.error.code).toBe('DRIVER_NOT_FOUND');
    });

    it('moving the trip moves the driver\'s hold with it', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const a = await booked('9833333333');
      const c = await booked('9844444444');
      const first = (await plan(a.bookingId).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${first.id}/driver`, { driverId: ramesh.id }).expect(200);

      // A second trip in the afternoon, same driver: fine.
      const second = (await plan(c.bookingId, { windowFrom: at(DAY, '14:00'), windowTo: at(DAY, '17:00') }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${second.id}/driver`, { driverId: ramesh.id }).expect(200);
      // Dragging the afternoon trip on top of the morning one is refused, and leaves it where it was.
      expect((await as(vendorToken).patch(`/v1/partner/deliveries/${second.id}`, { windowFrom: FROM, windowTo: TO }).expect(409)).body.error.code).toBe('DRIVER_BUSY');
      expect(new Date((await run(second.id)).windowFrom).toISOString()).toBe(new Date(at(DAY, '14:00')).toISOString());
    });

    it('lists the vendor\'s drivers with what each is on and has finished', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      await makeDriver('Suresh', '2222');
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: ramesh.id }).expect(200);

      const drivers = (await as(vendorToken).get('/v1/partner/drivers').expect(200)).body.items;
      expect(drivers.map((d: { name: string; openTasks: number }) => [d.name, d.openTasks])).toEqual([['Ramesh', 1], ['Suresh', 0]]);
      expect(drivers[0].hasLogin).toBe(false);
    });
  });

  // ---------- what a driver may reach ----------

  describe('a driver\'s access', () => {
    it('sees their own trips and nobody else\'s', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const suresh = await makeDriver('Suresh', '2222');
      const mine = await booked('9833333333');
      const theirs = await booked('9844444444');
      const a = (await plan(mine.bookingId).expect(201)).body;
      const c = (await plan(theirs.bookingId, { windowFrom: at(DAY, '14:00'), windowTo: at(DAY, '17:00') }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${a.id}/driver`, { driverId: ramesh.id }).expect(200);
      await as(vendorToken).post(`/v1/partner/deliveries/${c.id}/driver`, { driverId: suresh.id }).expect(200);

      const rameshToken = await driverLogin(ramesh.id, '9866666666');
      const tasks = (await as(rameshToken).get('/v1/driver/tasks').expect(200)).body.items;
      expect(tasks).toHaveLength(1);
      expect(tasks[0].id).toBe(a.id);

      // Suresh's trip is not theirs to open, and answers the same as one that does not exist.
      await as(rameshToken).get(`/v1/driver/tasks/${c.id}`).expect(404);
      await as(rameshToken).post(`/v1/driver/tasks/${c.id}/start`).expect(404);
      await as(rameshToken).post(`/v1/driver/tasks/${c.id}/fail`, { reason: 'Not mine' }).expect(404);
    });

    it('is told the address and a number to ring, and nothing about the money', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { instructions: 'Back gate' }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: ramesh.id }).expect(200);
      const rameshToken = await driverLogin(ramesh.id, '9866666666');

      const task = (await as(rameshToken).get(`/v1/driver/tasks/${r.id}`).expect(200)).body;
      expect(task).toMatchObject({
        address: '14 Civil Lines, near the clock tower, Prayagraj',
        instructions: 'Back gate',
        contactPhone: '9833333333',
        vendorName: 'Shree Tent House',
      });
      // What the booking is worth is the vendor's business, not the person carrying the chairs.
      for (const k of ['amountPaise', 'advancePaise', 'depositPaise', 'customerId', 'staff', 'driver']) expect(task[k]).toBeUndefined();
    });

    /**
     * The gate is rate-limited, and the budget has to belong to the **driver**, not to the address
     * they called from. Keyed by IP — which is what the default throttler does — a fleet behind one
     * carrier NAT, or two drivers on the same lorry's hotspot, would share twenty confirmations a
     * minute, and a driver standing at a customer's gate would be refused because of a delivery
     * somebody else made. This is the tracker that decides, checked directly: exercising the limit
     * over HTTP would need twenty-one real trips.
     */
    it('gives each driver their own gate budget, not one per address', () => {
      const ip = { ip: '203.0.113.9', headers: {} };
      const ramesh = { ip: '203.0.113.9', headers: { authorization: 'Bearer ramesh-token' } };
      const suresh = { ip: '203.0.113.9', headers: { authorization: 'Bearer suresh-token' } };

      // Same lorry, same hotspot, two drivers: two budgets.
      expect(callerTracker(ramesh)).not.toBe(callerTracker(suresh));
      expect(callerTracker(ramesh)).toBe(callerTracker({ ...ramesh, ip: '198.51.100.4' }));

      // A token is a credential: it is hashed, never stored as the key itself.
      expect(callerTracker(ramesh)).not.toContain('ramesh-token');

      // Nothing to key on falls back to the address, which is what the OTP endpoints want.
      expect(callerTracker(ip)).toBe('ip:203.0.113.9');
      expect(callerTracker({ ip: '203.0.113.9', headers: { authorization: 'Basic nonsense' } })).toBe('ip:203.0.113.9');
    });

    /**
     * The hole this used to have: keyed on the token, a phone grinding through codes only had to
     * refresh between runs to get a fresh twenty — the cheapest possible thing for it to do. The
     * budget belongs to the driver, so it has to survive the credential being replaced.
     */
    it('keeps one budget across a token refresh, and still separates two drivers', () => {
      const jwt = (claims: object) =>
        `${Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
      const bearer = (token: string) => ({ ip: '203.0.113.9', headers: { authorization: `Bearer ${token}` } });

      // Same driver, same session, a refreshed token: a different credential, one budget.
      const before = bearer(jwt({ sub: 'driver-ramesh', sid: 'session-1', app: 'partner' }));
      const after = bearer(jwt({ sub: 'driver-ramesh', sid: 'session-2', app: 'partner' }));
      expect(callerTracker(before)).toBe(callerTracker(after));

      // A different driver is still a different budget.
      expect(callerTracker(before)).not.toBe(callerTracker(bearer(jwt({ sub: 'driver-suresh', sid: 'session-3', app: 'partner' }))));

      // Anything that is not a readable JWT falls back to hashing the token rather than throwing.
      expect(callerTracker(bearer('not.a.jwt'))).toMatch(/^t:/);
      expect(callerTracker(bearer('opaque'))).toMatch(/^t:/);
      expect(callerTracker(bearer('opaque'))).not.toContain('opaque');
    });

    it('is given the manifest on the stop, but not on the list of stops', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: ramesh.id }).expect(201)).body;
      const rameshToken = await driverLogin(ramesh.id, '9866666666');

      // Without this a driver can reach `dispatch` but has no way to learn a line's id, so the route
      // only works for a caller who already knows what to send. They are loading a lorry: they need
      // to be told what goes on it.
      const task = (await as(rameshToken).get(`/v1/driver/tasks/${r.id}`).expect(200)).body;
      expect(task.lines).toHaveLength(1);
      expect(task.lines[0]).toMatchObject({ id: b.lineId, name: expect.stringContaining('Plastic chair'), unit: 'piece', qty: 20, dispatchedQty: 0 });
      // Four fields and no money — the same rule the rest of the driver's copy follows.
      for (const k of ['unitPaise', 'amountPaise', 'depositPaise', 'damagePaise']) expect(task.lines[0][k]).toBeUndefined();

      // One extra query belongs on the stop a driver opened, not on every row of a list they scroll.
      const list = (await as(rameshToken).get('/v1/driver/tasks').expect(200)).body.items;
      expect(list).toHaveLength(1);
      expect(list[0].lines).toBeUndefined();

      // And it is what the driver actually dispatches with.
      await as(rameshToken).post(`/v1/driver/tasks/${r.id}/dispatch`, {
        lines: task.lines.map((l: { id: string; qty: number }) => ({ lineId: l.id, qty: l.qty })),
      }).expect(200);
      expect((await as(rameshToken).get(`/v1/driver/tasks/${r.id}`).expect(200)).body.lines[0].dispatchedQty).toBe(20);
      await consistent();
    });

    it('a vendor who is not a driver, and a customer, get nowhere near the driver routes', async () => {
      const b = await booked();
      expect((await as(vendorToken).get('/v1/driver/tasks').expect(403)).body.error.code).toBe('NOT_A_DRIVER');
      expect((await as(b.customer.token).get('/v1/driver/tasks').expect(403)).body.error.code).toBe('PARTNER_APP_ONLY');
      await t.http().get('/v1/driver/tasks').expect(401);
    });

    it('a driver taken off a trip stops being able to touch it', async () => {
      const ramesh = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: ramesh.id }).expect(200);
      const rameshToken = await driverLogin(ramesh.id, '9866666666');
      await as(rameshToken).get(`/v1/driver/tasks/${r.id}`).expect(200);

      await as(vendorToken).patch(`/v1/partner/deliveries/${r.id}`, { driverId: null }).expect(200);
      await as(rameshToken).get(`/v1/driver/tasks/${r.id}`).expect(404);
      expect((await as(rameshToken).get('/v1/driver/tasks').expect(200)).body.items).toEqual([]);
    });
  });

  // ---------- the trip ----------

  describe('the trip, end to end', () => {
    /** A booking with a driver assigned and logged in, ready to leave. */
    const ready = async (phone = '9833333333', driverPhone = '9866666666') => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked(phone);
      const r = (await plan(b.bookingId).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/driver`, { driverId: driver.id }).expect(200);
      const token = await driverLogin(driver.id, driverPhone);
      return { ...b, runId: r.id as string, driver, driverToken: token };
    };

    it('walks scheduled → assigned → dispatched → out_for_delivery → delivered, and the stock follows', async () => {
      const d = await ready();
      expect((await run(d.runId)).status).toBe('assigned');

      const dispatched = (await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(200)).body;
      expect(dispatched.status).toBe('dispatched');
      // The booking's own state moved too — the run drove the fulfilment step rather than copying it.
      expect((await as(vendorToken).get(`/v1/partner/bookings/${d.bookingId}/rental`).expect(200)).body.fulfilment).toBe('dispatched');
      expect(await item(d.chair.id)).toMatchObject({ totalQty: 100, outQty: 20, bookedQty: 0, availableNow: 80 });

      expect((await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/start`).expect(200)).body.status).toBe('out_for_delivery');

      const otp = await code(d.customer.token, d.bookingId);
      const done = (await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/confirm`, {
        lines: [{ lineId: d.lineId, qty: 20 }], customerCode: otp,
      }).expect(200)).body;
      expect(done.status).toBe('delivered');
      expect(done.completedAt).toBeTruthy();
      expect((await as(vendorToken).get(`/v1/partner/bookings/${d.bookingId}/rental`).expect(200)).body.fulfilment).toBe('delivered');
      await consistent();
    });

    it('records the driver as the one who did it, not the vendor', async () => {
      const d = await ready();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(200);
      const driverUser = (await t.db.one<{ user_id: string }>(t.db, 'SELECT user_id FROM resources WHERE id = $1', [d.driver.id]))!.user_id;
      const move = await t.db.one<{ actor_id: string }>(t.db, `SELECT actor_id FROM inventory_movements WHERE booking_id = $1 AND kind = 'dispatch'`, [d.bookingId]);
      expect(move!.actor_id).toBe(driverUser);
      const step = await t.db.one<{ recorded_by: string }>(t.db, `SELECT recorded_by FROM booking_inspections WHERE booking_id = $1 AND phase = 'dispatch'`, [d.bookingId]);
      expect(step!.recorded_by).toBe(driverUser);
    });

    it('a partial delivery is recorded as partial, and the booking says what is short', async () => {
      const d = await ready();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(200);
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/start`).expect(200);
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/confirm`, {
        lines: [{ lineId: d.lineId, qty: 15 }], customerCode: await code(d.customer.token, d.bookingId),
      }).expect(200);

      const view = (await as(vendorToken).get(`/v1/partner/bookings/${d.bookingId}/rental`).expect(200)).body;
      expect(view.lines[0]).toMatchObject({ qty: 20, dispatchedQty: 20, deliveredQty: 15 });
      // Five were dispatched and never handed over: they are still out, not quietly back in stock.
      expect(await item(d.chair.id)).toMatchObject({ outQty: 20, availableNow: 80 });
      await consistent();
    });

    it('refuses to hand over more than left the yard', async () => {
      const d = await ready();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 10 }] }).expect(200);
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/start`).expect(200);
      const err = (await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/confirm`, {
        lines: [{ lineId: d.lineId, qty: 11 }], customerCode: await code(d.customer.token, d.bookingId),
      }).expect(400)).body.error;
      expect(err).toMatchObject({ code: 'QUANTITY_OUT_OF_RANGE', max: 10 });
    });

    it('dispatching twice is refused, and nothing is deducted a second time', async () => {
      const d = await ready();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(200);
      expect((await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/dispatch`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(409)).body.error.code).toBe('RUN_BAD_STEP');
      const moves = await t.db.query(`SELECT qty FROM inventory_movements WHERE booking_id = $1 AND kind = 'dispatch'`, [d.bookingId]);
      expect(moves.rows).toHaveLength(1);
      await consistent();
    });

    it('the steps cannot be taken out of order', async () => {
      const d = await ready();
      // Nothing has left the yard, so there is nothing to be out for delivery with.
      expect((await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/start`).expect(409)).body.error.code).toBe('RUN_BAD_STEP');
      expect((await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/confirm`, { lines: [{ lineId: d.lineId, qty: 20 }] }).expect(409)).body.error.code).toBe('RUN_BAD_STEP');
    });

    it('an unassigned trip cannot be dispatched by anyone', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(409)).body.error.code).toBe('RUN_BAD_STEP');
    });

    it('the vendor can drive it themselves', async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      expect(r.status).toBe('assigned');
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/start`).expect(200);
      const done = (await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/confirm`, {
        lines: [{ lineId: b.lineId, qty: 20 }], customerCode: await code(b.customer.token, b.bookingId),
      }).expect(200)).body;
      expect(done.status).toBe('delivered');
      await consistent();
    });
  });

  // ---------- the customer's code ----------

  describe('the customer\'s code at the gate', () => {
    const atTheGate = async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      const token = await driverLogin(driver.id, '9866666666');
      await as(token).post(`/v1/driver/tasks/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(200);
      await as(token).post(`/v1/driver/tasks/${r.id}/start`).expect(200);
      return { ...b, runId: r.id as string, driverToken: token };
    };
    const confirm = (d: { driverToken: string; runId: string; lineId: string }, customerCode?: string) =>
      as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/confirm`, { lines: [{ lineId: d.lineId, qty: 20 }], ...(customerCode ? { customerCode } : {}) });

    it('a wrong code is refused and the goods stay undelivered', async () => {
      const d = await atTheGate();
      await code(d.customer.token, d.bookingId);
      const wrong = (await confirm(d, '000000').expect(400)).body.error;
      expect(wrong.code).toBe('CODE_INVALID');
      expect((await run(d.runId)).status).toBe('out_for_delivery');
    });

    it('a code is good once; the same digits a second time are refused', async () => {
      const d = await atTheGate();
      const otp = await code(d.customer.token, d.bookingId);
      await confirm(d, otp).expect(200);

      // The run is finished, so the second attempt is refused before the code is looked at — and
      // the two sides are told so differently on purpose. A driver's live task list no longer has
      // this trip in it, so to them it is simply not there; the vendor, who can see every trip they
      // have ever run, is told what is actually wrong with this one.
      await confirm(d, otp).expect(404);
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${d.runId}/confirm`, {
        lines: [{ lineId: d.lineId, qty: 20 }], customerCode: otp,
      }).expect(409)).body.error.code).toBe('RUN_BAD_STEP');

      const used = await t.db.one<{ used_at: Date | null }>(t.db, `SELECT used_at FROM handover_codes WHERE booking_id = $1 AND phase = 'delivery'`, [d.bookingId]);
      expect(used!.used_at).not.toBeNull();
    });

    it('opening the code again makes the old one stop working', async () => {
      const d = await atTheGate();
      const first = await code(d.customer.token, d.bookingId);
      const second = await code(d.customer.token, d.bookingId);
      expect(second).not.toBe(first);
      // Issuing replaces the unused code outright, so the old digits are not "expired" — they are
      // simply not the code any more, and are refused as a wrong one.
      expect((await confirm(d, first).expect(400)).body.error.code).toBe('CODE_INVALID');
      await confirm(d, second).expect(200);
    });

    it('an expired code is refused', async () => {
      const d = await atTheGate();
      const otp = await code(d.customer.token, d.bookingId);
      await t.db.query(`UPDATE handover_codes SET expires_at = now() - interval '1 minute' WHERE booking_id = $1`, [d.bookingId]);
      expect((await confirm(d, otp).expect(400)).body.error.code).toBe('CODE_EXPIRED');
    });

    it('five wrong tries lock the code out', async () => {
      const d = await atTheGate();
      await code(d.customer.token, d.bookingId);
      for (let i = 0; i < 5; i++) await confirm(d, '000000').expect(400);
      expect((await confirm(d, '000000').expect(429)).body.error.code).toBe('TOO_MANY_ATTEMPTS');
    });

    it('the code is never in any response but the customer\'s own', async () => {
      const d = await atTheGate();
      const otp = await code(d.customer.token, d.bookingId);
      const seen = [
        JSON.stringify((await as(vendorToken).get(`/v1/partner/deliveries/${d.runId}`).expect(200)).body),
        JSON.stringify((await as(d.driverToken).get(`/v1/driver/tasks/${d.runId}`).expect(200)).body),
        JSON.stringify((await as(vendorToken).get(`/v1/partner/bookings/${d.bookingId}/rental`).expect(200)).body),
        JSON.stringify((await as(vendorToken).get('/v1/partner/deliveries').expect(200)).body),
      ];
      for (const body of seen) expect(body).not.toContain(otp);
      // And only a hash of it is kept.
      const row = await t.db.one<{ code_hash: string }>(t.db, `SELECT code_hash FROM handover_codes WHERE booking_id = $1 AND phase = 'delivery'`, [d.bookingId]);
      expect(row!.code_hash).not.toContain(otp);
      expect(row!.code_hash).toHaveLength(64);
    });

    it('another customer cannot get a code for this booking', async () => {
      const d = await atTheGate();
      const other = await customer('9877777777');
      await as(other.token).get(`/v1/bookings/${d.bookingId}/handover-code`).expect(404);
    });

    it('a delivery can be recorded without a code, and says so', async () => {
      const d = await atTheGate();
      await confirm(d).expect(200);
      const step = await t.db.one<{ confirmed_by: string | null }>(t.db, `SELECT confirmed_by FROM booking_inspections WHERE booking_id = $1 AND phase = 'delivery'`, [d.bookingId]);
      expect(step!.confirmed_by).toBeNull();
    });
  });

  // ---------- when it goes wrong ----------

  describe('failures', () => {
    const outForDelivery = async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      const token = await driverLogin(driver.id, '9866666666');
      await as(token).post(`/v1/driver/tasks/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(200);
      await as(token).post(`/v1/driver/tasks/${r.id}/start`).expect(200);
      return { ...b, runId: r.id as string, driverToken: token, driver };
    };

    it('a failed delivery is finished, says why, and makes room for another try', async () => {
      const d = await outForDelivery();
      const failed = (await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/fail`, { reason: 'Nobody at the venue' }).expect(200)).body;
      expect(failed).toMatchObject({ status: 'failed', failureReason: 'Nobody at the venue' });

      // The vendor plans another attempt; it is a new row, and it counts.
      const again = (await as(vendorToken).post(`/v1/partner/deliveries/${d.runId}/retry`, {
        kind: 'delivery', windowFrom: at(DAY, '15:00'), windowTo: at(DAY, '18:00'),
      }).expect(201)).body;
      expect(again).toMatchObject({ attempt: 2, status: 'scheduled' });
      expect(again.id).not.toBe(d.runId);
      // The failure stays on the record rather than being edited away.
      expect((await run(d.runId)).status).toBe('failed');
      await consistent();
    });

    it('a failure needs a reason', async () => {
      const d = await outForDelivery();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/fail`, { reason: 'x' }).expect(400);
      expect((await run(d.runId)).status).toBe('out_for_delivery');
    });

    it('a trip that has left cannot be cancelled, only failed', async () => {
      const d = await outForDelivery();
      expect((await as(vendorToken).del(`/v1/partner/deliveries/${d.runId}`).expect(409)).body.error.code).toBe('RUN_UNDERWAY');
      expect((await as(vendorToken).patch(`/v1/partner/deliveries/${d.runId}`, { windowFrom: at(DAY, '20:00'), windowTo: at(DAY, '22:00') }).expect(409)).body.error.code).toBe('RUN_UNDERWAY');
    });

    it('only a failed trip is retried', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/retry`, { kind: 'delivery', windowFrom: FROM, windowTo: TO }).expect(409)).body.error.code).toBe('RUN_NOT_FAILED');
    });

    it('a failed delivery leaves the stock where it actually is — out, not back', async () => {
      const d = await outForDelivery();
      await as(d.driverToken).post(`/v1/driver/tasks/${d.runId}/fail`, { reason: 'Lorry broke down on the way' }).expect(200);
      // The chairs are on a broken-down lorry. They are not available to anybody.
      expect(await item(d.chair.id)).toMatchObject({ outQty: 20, availableNow: 80 });
      await consistent();
    });
  });

  // ---------- pickup ----------

  describe('pickup', () => {
    const delivered = async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      const token = await driverLogin(driver.id, '9866666666');
      await as(token).post(`/v1/driver/tasks/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(200);
      await as(token).post(`/v1/driver/tasks/${r.id}/start`).expect(200);
      await as(token).post(`/v1/driver/tasks/${r.id}/confirm`, { lines: [{ lineId: b.lineId, qty: 20 }], customerCode: await code(b.customer.token, b.bookingId) }).expect(200);
      return { ...b, driver, driverToken: token };
    };

    it('is scheduled, driven and counted, and only verification puts stock back', async () => {
      const d = await delivered();
      const p = (await plan(d.bookingId, { kind: 'pickup', windowFrom: at(NEXT, '09:00'), windowTo: at(NEXT, '12:00'), driverId: d.driver.id }).expect(201)).body;
      expect(p).toMatchObject({ kind: 'pickup', status: 'assigned' });

      // A pickup has nothing to dispatch: it starts when the driver sets off.
      expect((await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/dispatch`, { lines: [] }).expect(400)).body.error.code).toBe('RUN_KIND');
      expect((await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/start`).expect(200)).body.status).toBe('out_for_delivery');

      const done = (await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/confirm`, {
        returnLines: [{ lineId: d.lineId, returned: 18, damaged: 2, missing: 0 }],
        customerCode: await code(d.customer.token, d.bookingId),
      }).expect(200)).body;
      expect(done.status).toBe('delivered');
      expect((await as(vendorToken).get(`/v1/partner/bookings/${d.bookingId}/rental`).expect(200)).body.fulfilment).toBe('return_pending');
      // Counted, not yet verified: nothing is back in the yard.
      expect(await item(d.chair.id)).toMatchObject({ totalQty: 100, outQty: 20, damagedQty: 0 });

      await as(vendorToken).post(`/v1/partner/bookings/${d.bookingId}/rental/verify`).expect(200);
      expect(await item(d.chair.id)).toMatchObject({ totalQty: 100, outQty: 0, damagedQty: 2, availableNow: 98 });
      await consistent();
    });

    it('a count that does not add up to what was dispatched is refused', async () => {
      const d = await delivered();
      const p = (await plan(d.bookingId, { kind: 'pickup', windowFrom: at(NEXT, '09:00'), windowTo: at(NEXT, '12:00'), driverId: d.driver.id }).expect(201)).body;
      await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/start`).expect(200);
      const err = (await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/confirm`, {
        returnLines: [{ lineId: d.lineId, returned: 10, damaged: 2, missing: 0 }],
      }).expect(400)).body.error;
      expect(err).toMatchObject({ code: 'RETURN_COUNT_MISMATCH', dispatched: 20 });
      await consistent();
    });

    it('a failed pickup leaves the items at the venue and lets the vendor try again', async () => {
      const d = await delivered();
      const p = (await plan(d.bookingId, { kind: 'pickup', windowFrom: at(NEXT, '09:00'), windowTo: at(NEXT, '12:00'), driverId: d.driver.id }).expect(201)).body;
      await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/start`).expect(200);
      await as(d.driverToken).post(`/v1/driver/tasks/${p.id}/fail`, { reason: 'Venue locked, nobody there' }).expect(200);

      expect(await item(d.chair.id)).toMatchObject({ outQty: 20 });
      const again = (await as(vendorToken).post(`/v1/partner/deliveries/${p.id}/retry`, {
        kind: 'pickup', windowFrom: at(inDays(12), '09:00'), windowTo: at(inDays(12), '12:00'),
      }).expect(201)).body;
      expect(again).toMatchObject({ kind: 'pickup', attempt: 2 });
      await consistent();
    });
  });

  // ---------- the booking underneath ----------

  describe('the booking underneath the trip', () => {
    it('a cancelled booking stops its planned delivery dead', async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      await as(b.customer.token).post(`/v1/bookings/${b.bookingId}/cancel`, { reason: 'Changed the venue' }).expect(200);

      expect((await as(vendorToken).post(`/v1/partner/deliveries/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(409)).body.error.code).toBe('BOOKING_BAD_STATUS');
      // The chairs went back on the shelf when the booking was cancelled, not when the run was.
      expect(await item(b.chair.id)).toMatchObject({ availableNow: 100, bookedQty: 0, outQty: 0 });
      await consistent();
    });

    it('the customer is told when it is coming, who is bringing it, and when it has left', async () => {
      const driver = await makeDriver('Ramesh', '1111');
      const b = await booked();
      const r = (await plan(b.bookingId, { driverId: driver.id }).expect(201)).body;
      const token = await driverLogin(driver.id, '9866666666');

      const mine = (await as(b.customer.token).get(`/v1/bookings/${b.bookingId}/deliveries`).expect(200)).body.items;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ kind: 'delivery', status: 'assigned', driver: { name: 'Ramesh' } });
      // The customer sees the driver's name and number, not the vendor's staffing.
      expect(mine[0].vehicle).toBeUndefined();
      expect(mine[0].staff).toBeUndefined();
      expect(mine[0].contactPhone).toBeUndefined();

      await as(token).post(`/v1/driver/tasks/${r.id}/dispatch`, { lines: [{ lineId: b.lineId, qty: 20 }] }).expect(200);
      await as(token).post(`/v1/driver/tasks/${r.id}/start`).expect(200);
      const kinds = (await t.db.query<{ kind: string }>(
        `SELECT kind FROM notifications WHERE user_id = $1 ORDER BY created_at`, [await customerId(b.bookingId)],
      )).rows.map((n) => n.kind);
      expect(kinds).toEqual(expect.arrayContaining(['delivery_scheduled', 'rental_dispatched', 'delivery_out']));
      // "On the way" is said once, by the step that knows it; the run does not repeat it.
      expect(kinds.filter((k) => k === 'rental_dispatched')).toHaveLength(1);
    });

    it('another vendor cannot see or touch this trip', async () => {
      const b = await booked();
      const r = (await plan(b.bookingId).expect(201)).body;
      const rival = await makeVendor('9855555555', 'Rival Tent House');

      await as(rival.token).get(`/v1/partner/deliveries/${r.id}`).expect(404);
      await as(rival.token).patch(`/v1/partner/deliveries/${r.id}`, { instructions: 'mine now' }).expect(404);
      await as(rival.token).del(`/v1/partner/deliveries/${r.id}`).expect(404);
      await as(rival.token).post(`/v1/partner/bookings/${b.bookingId}/deliveries`, { kind: 'pickup', windowFrom: FROM, windowTo: TO }).expect(404);
      expect((await as(rival.token).get('/v1/partner/deliveries').expect(200)).body.items).toEqual([]);
      expect((await run(r.id)).instructions).toBeNull();
    });

    it('the schedule is paged', async () => {
      for (let i = 0; i < 4; i++) {
        const b = await booked(`98300000${10 + i}`);
        await plan(b.bookingId, { windowFrom: at(inDays(10 + i), '08:00'), windowTo: at(inDays(10 + i), '11:00') }).expect(201);
      }
      const first = (await as(vendorToken).get('/v1/partner/deliveries?limit=2').expect(200)).body;
      expect(first.items).toHaveLength(2);
      expect(first).toMatchObject({ hasMore: true, total: 4 });
      const second = (await as(vendorToken).get('/v1/partner/deliveries?limit=2&offset=2').expect(200)).body;
      expect(second.items).toHaveLength(2);
      expect(second.hasMore).toBe(false);
      const ids = [...first.items, ...second.items].map((r: { id: string }) => r.id);
      expect(new Set(ids).size).toBe(4);
    });
  });
});
