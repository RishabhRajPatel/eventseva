// P0 pass 2: production-readiness races, driven by real parallel HTTP requests against a real
// PostgreSQL (the isolated `eventseva_test` database the global setup builds from the migrations).
//
// Every test here asserts on the database afterwards, not only on the HTTP replies: a race that
// answers 201 twice and leaves one row is a different bug from one that leaves two rows, and only
// the second oversells. Where a race needs an exact interleaving that `Promise.all` cannot pin down
// (one transaction reading a row, a second committing a change to it, the first then taking the
// lock), the test drives two Postgres sessions by hand and says so.
import { todayIst } from '../src/bookings/booking.rules';
import { BookingsService } from '../src/bookings/bookings.service';
import { FakeGateway, PAYMENT_GATEWAY } from '../src/payments/gateway';
import { PaymentEventsService } from '../src/payments/payment-events.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(20);
const NEXT = inDays(21);

/** Ten customer phones, each on its own /24 so the per-IP OTP limit never trips. */
const PHONES = ['9833333333', '9844444444', '9855555555', '9866666666', '9877777777',
  '9888888888', '9899999999', '9800000011', '9800000022', '9800000033'];

describe('P0 pass 2 — booking, rental and payment races', () => {
  let t: TestApp;
  let bookings: BookingsService;
  let gateway: FakeGateway;
  let cityId: number;

  beforeAll(async () => {
    t = await createTestApp();
    bookings = t.app.get(BookingsService);
    gateway = t.app.get(PAYMENT_GATEWAY);
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());

  beforeEach(async () => {
    await t.reset();
    gateway.refunds.length = 0;
  });

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  const vendor = async (phone: string, slug: string) => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    const cat = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: `Vendor ${phone.slice(-3)}`, categoryId: cat, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [id]);
    return { token, id: id as string };
  };

  const customer = async (phone: string, eventDate = DAY) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate, cityId, venueAddress: 'Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    return { token, eventId: event.id as string, phone };
  };
  /** n customers, each with an event — made up front so the race itself is only the booking call. */
  const customers = (n: number, eventDate = DAY) => Promise.all(PHONES.slice(0, n).map((p) => customer(p, eventDate)));

  // ---------- database probes ----------

  /** Quantity of a pool held right now by live holds (what a second booking would have to clear). */
  const heldQty = async (poolKey: string) =>
    (await t.db.one<{ n: number }>(t.db,
      `SELECT COALESCE(sum(qty), 0)::int AS n FROM capacity_holds
        WHERE pool_key = $1 AND (status = 'active' OR (status = 'hold' AND expires_at > now()))`, [poolKey]))!.n;
  const itemHeld = (itemId: string) => heldQty(`item:${itemId}`);
  const liveReservations = async (resourceId?: string) =>
    (await t.db.one<{ n: number }>(t.db,
      `SELECT count(*)::int AS n FROM reservations
        WHERE ($1::uuid IS NULL OR resource_id = $1) AND (status = 'active' OR (status = 'hold' AND expires_at > now()))`, [resourceId ?? null]))!.n;
  const statusOf = async (bookingId: string) =>
    (await t.db.one<{ status: string }>(t.db, 'SELECT status FROM bookings WHERE id = $1', [bookingId]))!.status;
  const countRows = async (sql: string, params: unknown[] = []) =>
    (await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM (${sql}) x`, params))!.n;

  /** Deadlocks Postgres has broken up in this database so far; a race that deadlocks moves it. */
  const deadlocks = async () =>
    (await t.db.one<{ n: number }>(t.db, `SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()`))!.n;

  const ok = (results: { status: number }[], code = 201) => results.filter((r) => r.status === code).length;
  const errs = (results: { status: number; body: { error?: { code?: string } } }[]) =>
    results.filter((r) => r.status >= 400).map((r) => r.body.error?.code);

  // ============================================================
  // 1. Booking availability concurrency
  // ============================================================

  describe('1. booking availability concurrency', () => {
    /** A DJ booked by the hour: the vendor's crew is one exclusive resource. */
    const djService = async (v: { token: string }, rules: object = {}) =>
      (await as(v.token).post('/v1/partner/engine-services', {
        title: 'DJ night', pricing: { model: 'hourly', ratePaise: 300_000 }, rules,
      }).expect(201)).body.id as string;
    const djLine = (eventId: string, serviceId: string, from: string, until: string, day = DAY) =>
      ({ eventId, serviceId, startsAt: at(day, from), endsAt: at(day, until), answers: { occasion: 'sangeet' } });

    it('eight customers book the same vendor slot at the same moment: exactly one booking, one reservation', async () => {
      const v = await vendor('9811111111', 'dj');
      const svc = await djService(v);
      const people = await customers(8);
      const results = await Promise.all(people.map((c) => as(c.token).post('/v1/engine-bookings', djLine(c.eventId, svc, '19:00', '22:00'))));

      expect(ok(results)).toBe(1);
      expect(new Set(errs(results))).toEqual(new Set(['NOT_AVAILABLE']));
      // The database, not the replies: one live reservation, one live booking.
      expect(await liveReservations()).toBe(1);
      expect(await countRows(`SELECT 1 FROM bookings WHERE status IN ('requested','accepted','confirmed')`)).toBe(1);
      // The losers left nothing behind — no orphan booking rows rolled forward past their failed hold.
      expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    }, 120_000);

    it('six vendor accepts of six day-slot requests at the same moment: exactly one takes the date', async () => {
      const v = await vendor('9811111111', 'dj');
      const svc = (await as(v.token).post('/v1/partner/services', { title: 'DJ', pricePaise: 1_500_000, unit: 'per_event' }).expect(201)).body.id;
      const people = await customers(6);
      const ids: string[] = [];
      for (const c of people) {
        ids.push((await as(c.token).post('/v1/bookings', { eventId: c.eventId, vendorId: v.id, serviceId: svc, slot: 'full' }).expect(201)).body.id);
      }
      const results = await Promise.all(ids.map((id) => as(v.token).post(`/v1/partner/bookings/${id}/accept`)));

      expect(ok(results, 200)).toBe(1);
      expect(new Set(errs(results))).toEqual(new Set(['SLOT_TAKEN']));
      expect(await countRows('SELECT 1 FROM availability WHERE vendor_id = $1', [v.id])).toBe(1);
      expect(await countRows(`SELECT 1 FROM bookings WHERE status = 'accepted'`)).toBe(1);
    }, 120_000);

    it('a pool of three teams under ten simultaneous bookings: exactly three get in', async () => {
      const v = await vendor('9811111111', 'decor');
      const svc = (await as(v.token).post('/v1/partner/engine-services', {
        title: 'Stage decor', pricing: { model: 'fixed', ratePaise: 1_000_000 }, rules: { maxConcurrent: 3 },
      }).expect(201)).body.id;
      const people = await customers(10);
      const results = await Promise.all(people.map((c) =>
        as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '12:00'), endsAt: at(DAY, '16:00'), answers: { theme: 'floral' } })));

      expect(ok(results)).toBe(3);
      expect(await heldQty(`service:${svc}`)).toBe(3);
      expect(await countRows(`SELECT 1 FROM bookings WHERE status IN ('requested','accepted','confirmed')`)).toBe(3);
    }, 120_000);

    it('a two-a-day limit under eight simultaneous bookings at different hours: exactly two', async () => {
      const v = await vendor('9811111111', 'decor');
      const svc = (await as(v.token).post('/v1/partner/engine-services', {
        title: 'Stage decor', pricing: { model: 'fixed', ratePaise: 1_000_000 }, rules: { maxConcurrent: 10, maxPerDay: 2 },
      }).expect(201)).body.id;
      const people = await customers(8);
      // Ten teams for eight bookings, so only the per-day limit — not the team pool — can refuse them.
      const results = await Promise.all(people.map((c) =>
        as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '12:00'), endsAt: at(DAY, '16:00'), answers: { theme: 'floral' } })));

      expect(ok(results)).toBe(2);
      expect(new Set(errs(results))).toEqual(new Set(['DAY_FULL']));
      expect(await countRows(`SELECT 1 FROM bookings WHERE day = $1 AND status IN ('requested','accepted','confirmed')`, [DAY])).toBe(2);
    }, 120_000);
  });

  // ============================================================
  // 2. Rental inventory concurrency
  // ============================================================

  describe('2. rental inventory concurrency', () => {
    let v: { token: string; id: string };
    let furniture: string;

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
    });

    const addItem = (body: object = {}) =>
      as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000, ...body,
      });
    const rentalServiceId = async () =>
      (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id as string;
    const rentalBody = async (eventId: string, lines: { itemId: string; qty: number }[], from = at(DAY, '10:00'), until = at(NEXT, '10:00')) =>
      ({ eventId, serviceId: await rentalServiceId(), startsAt: from, endsAt: until, lines });

    it('ten customers chase 100 units at 30 each: three win, stock never oversells', async () => {
      const chair = (await addItem().expect(201)).body;
      const people = await customers(10);
      const bodies = await Promise.all(people.map((c) => rentalBody(c.eventId, [{ itemId: chair.id, qty: 30 }])));
      const results = await Promise.all(people.map((c, i) => as(c.token).post('/v1/engine-bookings', bodies[i])));

      expect(ok(results)).toBe(3);
      expect(new Set(errs(results))).toEqual(new Set(['NOT_AVAILABLE']));
      const held = await itemHeld(chair.id);
      expect(held).toBe(90);
      expect(held).toBeLessThanOrEqual(100);
      // Every winner has its booking_lines; no loser left a line behind.
      expect(await countRows('SELECT 1 FROM booking_lines')).toBe(3);
    }, 120_000);

    it('eight customers chase the single last unit: exactly one gets it', async () => {
      const chair = (await addItem({ totalQty: 1, minQty: 1 }).expect(201)).body;
      const people = await customers(8);
      const bodies = await Promise.all(people.map((c) => rentalBody(c.eventId, [{ itemId: chair.id, qty: 1 }])));
      const results = await Promise.all(people.map((c, i) => as(c.token).post('/v1/engine-bookings', bodies[i])));

      expect(ok(results)).toBe(1);
      expect(await itemHeld(chair.id)).toBe(1);
    }, 120_000);

    it('uneven quantities racing for the last units never exceed the stock', async () => {
      const chair = (await addItem({ totalQty: 10, minQty: 1 }).expect(201)).body;
      const people = await customers(8);
      const qtys = [7, 6, 5, 4, 3, 3, 2, 1];
      const bodies = await Promise.all(people.map((c, i) => rentalBody(c.eventId, [{ itemId: chair.id, qty: qtys[i] }])));
      const results = await Promise.all(people.map((c, i) => as(c.token).post('/v1/engine-bookings', bodies[i])));

      const held = await itemHeld(chair.id);
      expect(held).toBeLessThanOrEqual(10);
      // Whatever the winners are, the holds add up to exactly what the 201s asked for.
      const won = results.map((r, i) => (r.status === 201 ? qtys[i] : 0)).reduce((a, b) => a + b, 0);
      expect(held).toBe(won);
      expect(ok(results)).toBeGreaterThanOrEqual(1);
    }, 120_000);

    it('two items in one cart line: a shortage of either books neither', async () => {
      const chair = (await addItem({ totalQty: 100, minQty: 1 }).expect(201)).body;
      const table = (await addItem({ name: 'Folding table', totalQty: 2, minQty: 1 }).expect(201)).body;
      const people = await customers(6);
      const bodies = await Promise.all(people.map((c) => rentalBody(c.eventId, [{ itemId: chair.id, qty: 10 }, { itemId: table.id, qty: 2 }])));
      const results = await Promise.all(people.map((c, i) => as(c.token).post('/v1/engine-bookings', bodies[i])));

      expect(ok(results)).toBe(1);
      // The losers failed on the table — and must not have kept a hold on the chairs.
      expect(await itemHeld(table.id)).toBe(2);
      expect(await itemHeld(chair.id)).toBe(10);
    }, 120_000);
  });

  // ============================================================
  // 3. Duplicate submissions and retries after a timeout
  // ============================================================

  describe('3. duplicate submissions and retries', () => {
    let v: { token: string; id: string };
    let furniture: string;
    let chair: { id: string };

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
      chair = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
      }).expect(201)).body;
    });

    const rentalServiceId = async () =>
      (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id as string;
    const rentalBody = async (eventId: string, qty = 10, from = at(DAY, '10:00'), until = at(NEXT, '10:00')) =>
      ({ eventId, serviceId: await rentalServiceId(), startsAt: from, endsAt: until, lines: [{ itemId: chair.id, qty }] });
    const withKey = (token: string, key: string, body: object) =>
      t.http().post('/v1/engine-bookings').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(body);

    it('eight simultaneous submits with one Idempotency-Key make one booking and hold stock once', async () => {
      const c = (await customers(1))[0];
      const body = await rentalBody(c.eventId, 25);
      const results = await Promise.all(Array.from({ length: 8 }, () => withKey(c.token, 'double-tap-0001', body)));

      expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
      expect(await itemHeld(chair.id)).toBe(25);
      expect(await countRows('SELECT 1 FROM booking_lines')).toBe(1);
    }, 120_000);

    it('a client that timed out and retried with the same key gets the first booking back, not a second', async () => {
      const c = (await customers(1))[0];
      const body = await rentalBody(c.eventId, 25);
      // The first call succeeded on the server; the client never saw the reply and tried again.
      const first = await withKey(c.token, 'retry-after-timeout-1', body);
      expect(first.status).toBe(201);
      const retry = await withKey(c.token, 'retry-after-timeout-1', body);

      expect(retry.body.id).toBe(first.body.id);
      expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
      expect(await itemHeld(chair.id)).toBe(25);
    }, 120_000);

    it('a retry WITHOUT an Idempotency-Key is a second booking that holds stock twice', async () => {
      const c = (await customers(1))[0];
      const body = await rentalBody(c.eventId, 25);
      const first = await as(c.token).post('/v1/engine-bookings', body);
      const retry = await as(c.token).post('/v1/engine-bookings', body);

      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      // Documented, not desired: without the header the server cannot tell a retry from a second
      // order, so the customer holds 50 chairs and pays for both unless one expires.
      expect(retry.body.id).not.toBe(first.body.id);
      expect(await itemHeld(chair.id)).toBe(50);
    }, 120_000);

    it('eight simultaneous cart checkouts with one Idempotency-Key make one checkout and one set of bookings', async () => {
      const c = (await customers(1))[0];
      const items = [{ ...(await rentalBody(c.eventId, 20)) }];
      const send = () => t.http().post('/v1/checkouts').set('Authorization', `Bearer ${c.token}`).set('Idempotency-Key', 'cart-tap-00001').send({ items });
      const results = await Promise.all(Array.from({ length: 8 }, send));

      expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect(await countRows('SELECT 1 FROM checkouts')).toBe(1);
      expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
      expect(await itemHeld(chair.id)).toBe(20);
    }, 120_000);

    it('five taps on "Pay" make one order and one payment row', async () => {
      const c = (await customers(1))[0];
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, 10)).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      const results = await Promise.all(Array.from({ length: 5 }, () => as(c.token).post(`/v1/bookings/${id}/pay`)));

      expect(ok(results, 200)).toBe(5);
      expect(new Set(results.map((r) => r.body.orderId)).size).toBe(1);
      expect(await countRows('SELECT 1 FROM payments WHERE booking_id = $1', [id])).toBe(1);
    }, 120_000);

    it('five simultaneous cancels cancel once and refund once', async () => {
      const c = (await customers(1))[0];
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, 40)).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      await as(c.token).post(`/v1/bookings/${id}/pay/dev`).expect(200);
      expect(await statusOf(id)).toBe('confirmed');

      const results = await Promise.all(Array.from({ length: 5 }, () => as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' })));

      expect(ok(results, 200)).toBe(1);
      expect(await statusOf(id)).toBe('cancelled_by_customer');
      expect(await itemHeld(chair.id)).toBe(0);
      expect(await countRows('SELECT 1 FROM refunds WHERE booking_id = $1', [id])).toBeLessThanOrEqual(1);
      expect(gateway.refunds.length).toBeLessThanOrEqual(1);
    }, 120_000);
  });

  // ============================================================
  // 4. Booking hold expiration and release
  // ============================================================

  describe('4. hold expiration and release', () => {
    let v: { token: string; id: string };
    let chair: { id: string };

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
      chair = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
      }).expect(201)).body;
    });

    const rentalBody = async (eventId: string, qty: number) => ({
      eventId,
      serviceId: (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id,
      startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId: chair.id, qty }],
    });

    it('a hold past its expiry frees the stock immediately, before any sweep runs', async () => {
      const [a, b] = await customers(2);
      const id = (await as(a.token).post('/v1/engine-bookings', await rentalBody(a.eventId, 100)).expect(201)).body.id;
      expect(await itemHeld(chair.id)).toBe(100);
      // The vendor never answered; the hold has run out, but the sweep has not noticed yet.
      await t.db.query(`UPDATE capacity_holds SET expires_at = now() - interval '1 second' WHERE booking_id = $1`, [id]);

      expect(await itemHeld(chair.id)).toBe(0);
      await as(b.token).post('/v1/engine-bookings', await rentalBody(b.eventId, 100)).expect(201);
      // The expired hold's row is still there but counts for nothing; the new booking holds the stock.
      expect(await itemHeld(chair.id)).toBe(100);
      expect(await statusOf(id)).toBe('requested');
    }, 120_000);

    it('the sweep expires an unanswered request once and releases its stock once, even run twice at the same moment', async () => {
      const c = (await customers(1))[0];
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, 60)).expect(201)).body.id;
      await t.db.query(`UPDATE bookings SET respond_by = now() - interval '1 minute' WHERE id = $1`, [id]);

      const [x, y] = await Promise.all([bookings.sweep(), bookings.sweep()]);

      expect(x.expired + y.expired).toBe(1);
      expect(await statusOf(id)).toBe('expired');
      expect(await itemHeld(chair.id)).toBe(0);
      expect(await countRows(`SELECT 1 FROM notifications WHERE kind = 'booking_expired'`)).toBe(1);
      expect(await countRows(`SELECT 1 FROM capacity_holds WHERE booking_id = $1 AND status = 'released'`, [id])).toBe(1);
    }, 120_000);

    it('an accepted booking whose payment time ran out is expired and its stock released exactly once', async () => {
      const c = (await customers(1))[0];
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, 60)).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      await t.db.query(`UPDATE bookings SET pay_by = now() - interval '1 minute' WHERE id = $1`, [id]);

      const [x, y] = await Promise.all([bookings.sweep(), bookings.sweep()]);

      expect(x.expired + y.expired).toBe(1);
      expect(await statusOf(id)).toBe('expired');
      expect(await itemHeld(chair.id)).toBe(0);
      // Both sides hear once each, not twice.
      expect(await countRows(`SELECT 1 FROM notifications WHERE kind = 'booking_expired'`)).toBe(2);
    }, 120_000);

    it('a payment landing after the hold lapsed and the stock went to someone else is refunded, never confirmed', async () => {
      const [a, b] = await customers(2);
      const id = (await as(a.token).post('/v1/engine-bookings', await rentalBody(a.eventId, 100)).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      const order = (await as(a.token).post(`/v1/bookings/${id}/pay`).expect(200)).body;

      // The customer walks away: the hold lapses and another customer takes every chair.
      await t.db.query(`UPDATE capacity_holds SET expires_at = now() - interval '1 second' WHERE booking_id = $1`, [id]);
      const other = (await as(b.token).post('/v1/engine-bookings', await rentalBody(b.eventId, 100)).expect(201)).body.id;
      // Only now does their payment land.
      const outcome = await bookings.paymentCaptured(order.orderId, 'pay_late_0001');

      expect(outcome).toBe('refunded');
      expect(await statusOf(id)).toBe('expired');
      expect(gateway.refunds).toEqual([{ paymentId: 'pay_late_0001', amountPaise: order.amountPaise }]);
      // The stock stayed with whoever actually holds it, and is not double-counted.
      expect(await itemHeld(chair.id)).toBe(100);
      expect(await countRows(`SELECT 1 FROM capacity_holds WHERE booking_id = $1 AND status IN ('hold','active')`, [other])).toBe(1);
    }, 120_000);

    it('payment and the expiry sweep at the same moment: confirmed, or expired and refunded — never both', async () => {
      for (let i = 0; i < 4; i++) {
        await t.reset();
        gateway.refunds.length = 0;
        v = await vendor('9811111111', 'tent');
        const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
          .find((c) => c.key === 'furniture')!.id;
        chair = (await as(v.token).post('/v1/partner/inventory', {
          name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
        }).expect(201)).body;
        const c = (await customers(1))[0];
        const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, 100)).expect(201)).body.id;
        await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
        const order = (await as(c.token).post(`/v1/bookings/${id}/pay`).expect(200)).body;
        await t.db.query(`UPDATE bookings SET pay_by = now() - interval '1 second' WHERE id = $1`, [id]);

        const [outcome] = await Promise.all([bookings.paymentCaptured(order.orderId, `pay_sweep_${i}`), bookings.sweep()]);
        const status = await statusOf(id);
        if (outcome === 'confirmed') {
          expect(status).toBe('confirmed');
          expect(gateway.refunds).toEqual([]);
          // Confirmed means the holds became the booking: active, with no expiry left on them.
          expect(await countRows(`SELECT 1 FROM capacity_holds WHERE booking_id = $1 AND status = 'active' AND expires_at IS NULL`, [id])).toBe(1);
        } else {
          expect(status).toBe('expired');
          expect(gateway.refunds).toEqual([{ paymentId: `pay_sweep_${i}`, amountPaise: order.amountPaise }]);
          expect(await itemHeld(chair.id)).toBe(0);
        }
      }
    }, 240_000);
  });

  // ============================================================
  // 5. Cancellation and inventory release
  // ============================================================

  describe('5. cancellation and inventory release', () => {
    let v: { token: string; id: string };
    let chair: { id: string };

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
      chair = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
      }).expect(201)).body;
    });

    const rentalBody = async (eventId: string, qty: number) => ({
      eventId,
      serviceId: (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id,
      startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId: chair.id, qty }],
    });
    const book = async (c: { token: string; eventId: string }, qty: number) => {
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, qty)).expect(201)).body.id as string;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      await as(c.token).post(`/v1/bookings/${id}/pay/dev`).expect(200);
      return id;
    };

    it('a cancellation frees the stock at once, and a customer waiting on it books straight away', async () => {
      const [a, b] = await customers(2);
      const id = await book(a, 100);
      expect((await as(b.token).post('/v1/engine-bookings', await rentalBody(b.eventId, 100))).status).toBe(409);

      await as(a.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' }).expect(200);

      expect(await itemHeld(chair.id)).toBe(0);
      await as(b.token).post('/v1/engine-bookings', await rentalBody(b.eventId, 100)).expect(201);
      expect(await itemHeld(chair.id)).toBe(100);
    }, 120_000);

    it('a cancellation and the sweep at the same moment release the stock exactly once', async () => {
      const c = (await customers(1))[0];
      const id = await book(c, 100);
      const [cancel] = await Promise.all([
        as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' }),
        bookings.sweep(),
      ]);

      expect(cancel.status).toBe(200);
      expect(await statusOf(id)).toBe('cancelled_by_customer');
      expect(await itemHeld(chair.id)).toBe(0);
      expect(await countRows(`SELECT 1 FROM capacity_holds WHERE booking_id = $1 AND status = 'released'`, [id])).toBe(1);
    }, 120_000);

    it('a vendor cancellation and a customer cancellation at the same moment close the booking once', async () => {
      const c = (await customers(1))[0];
      const id = await book(c, 100);
      const [byCustomer, byVendor] = await Promise.all([
        as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' }),
        as(v.token).post(`/v1/partner/bookings/${id}/cancel`, { reason: 'Van broke down' }),
      ]);

      expect([byCustomer.status, byVendor.status].sort()).toEqual([200, 409]);
      expect(['cancelled_by_customer', 'cancelled_by_vendor']).toContain(await statusOf(id));
      expect(await itemHeld(chair.id)).toBe(0);
      // One cancellation, so at most one refund of the advance — never two for the same money.
      expect(gateway.refunds.length).toBeLessThanOrEqual(1);
    }, 120_000);

    it('stock dispatched to an event stays out: cancelling is refused and the hold is not released', async () => {
      const c = (await customers(1))[0];
      const id = await book(c, 100);
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/prepare`).expect(200);
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/dispatch`, {
        lines: [{ lineId: (await t.db.one(t.db, 'SELECT id FROM booking_lines WHERE booking_id = $1', [id]))!.id, qty: 100 }],
      }).expect(200);

      expect((await as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' })).status).toBe(409);
      expect(await statusOf(id)).toBe('confirmed');
      expect(await itemHeld(chair.id)).toBe(100);
      // Out until it is checked back in, even past the booking's end.
      expect(await countRows(`SELECT 1 FROM capacity_holds WHERE booking_id = $1 AND until_returned`, [id])).toBe(1);
    }, 120_000);
  });

  // ============================================================
  // 6. Vendor changes while a customer is checking out
  // ============================================================

  describe('6. vendor availability changes during checkout', () => {
    let v: { token: string; id: string };
    let furniture: string;

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
    });

    const addItem = (body: object = {}) =>
      as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 10, depositPaise: 500, damagePaise: 30_000, ...body,
      });
    const rentalBody = async (eventId: string, itemId: string, qty: number) => ({
      eventId,
      serviceId: (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id,
      startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId, qty }],
    });
    /** The invariant stock must always keep: never more held than the vendor actually owns. */
    const assertNoOversell = async (itemId: string) => {
      const item = (await t.db.one<{ total_qty: number; repair_qty: number }>(t.db, 'SELECT total_qty, repair_qty FROM inventory_items WHERE id = $1', [itemId]))!;
      const held = await itemHeld(itemId);
      expect({ held, usable: item.total_qty - item.repair_qty }).toEqual({ held, usable: expect.any(Number) });
      expect(held).toBeLessThanOrEqual(item.total_qty - item.repair_qty);
    };

    it('a vendor cutting stock while customers book never leaves more booked than they own', async () => {
      // Repeated, because the window is between the booking reading the item and taking the pool
      // lock: one attempt proves nothing either way.
      for (let round = 0; round < 6; round++) {
        await t.reset();
        v = await vendor('9811111111', 'tent');
        furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
          .find((c) => c.key === 'furniture')!.id;
        const chair = (await addItem({ totalQty: 10, minQty: 1 }).expect(201)).body;
        const c = (await customers(1))[0];
        const body = await rentalBody(c.eventId, chair.id, 10);

        await Promise.all([
          as(c.token).post('/v1/engine-bookings', body),
          as(v.token).patch(`/v1/partner/inventory/${chair.id}`, { totalQty: 2 }),
        ]);

        await assertNoOversell(chair.id);
      }
    }, 240_000);

    it('a vendor blocking stock for themselves while customers book never oversells', async () => {
      for (let round = 0; round < 6; round++) {
        await t.reset();
        v = await vendor('9811111111', 'tent');
        furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
          .find((c) => c.key === 'furniture')!.id;
        const chair = (await addItem({ totalQty: 10, minQty: 1 }).expect(201)).body;
        const [a, b] = await customers(2);
        const bodyA = await rentalBody(a.eventId, chair.id, 6);
        const bodyB = await rentalBody(b.eventId, chair.id, 6);

        await Promise.all([
          as(a.token).post('/v1/engine-bookings', bodyA),
          as(b.token).post('/v1/engine-bookings', bodyB),
          as(v.token).post(`/v1/partner/inventory/${chair.id}/blocks`, { from: at(DAY, '00:00'), until: at(NEXT, '23:00'), qty: 5, note: 'Own function' }),
        ]);

        await assertNoOversell(chair.id);
      }
    }, 240_000);

    it('a vendor deactivating a service mid-checkout either books it or refuses it, never half', async () => {
      // Its own decor vendor: a tent vendor's engine service is the rental one, already made above.
      const decor = await vendor('9822222222', 'decor');
      const svc = (await as(decor.token).post('/v1/partner/engine-services', {
        title: 'Stage decor', pricing: { model: 'fixed', ratePaise: 1_000_000 }, rules: { maxConcurrent: 5 },
      }).expect(201)).body.id;
      const people = await customers(5);
      const line = (eventId: string) => ({ eventId, serviceId: svc, startsAt: at(DAY, '12:00'), endsAt: at(DAY, '16:00'), answers: { theme: 'floral' } });

      const results = await Promise.all([
        ...people.map((c) => as(c.token).post('/v1/engine-bookings', line(c.eventId))),
        as(decor.token).del(`/v1/partner/engine-services/${svc}`),
      ]);
      const bookingResults = results.slice(0, people.length);

      // Whatever the split, every booking that answered 201 is a whole booking with its hold.
      const made = await countRows(`SELECT 1 FROM bookings WHERE status IN ('requested','accepted','confirmed')`);
      expect(made).toBe(ok(bookingResults));
      expect(await heldQty(`service:${svc}`)).toBe(made);
      for (const r of bookingResults) expect([201, 404, 409]).toContain(r.status);
    }, 120_000);

    it('a vendor blocking the day while a customer books the crew does not leave both standing', async () => {
      // The window is between the booking reading the vendor's calendar and writing its
      // reservation, so this is repeated rather than tried once.
      for (let round = 0; round < 6; round++) {
        await t.reset();
        const dj = await vendor('9822222222', 'dj');
        const svc = (await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ night', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201)).body.id;
        const c = (await customers(1))[0];
        const line = { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '19:00'), endsAt: at(DAY, '22:00'), answers: { occasion: 'sangeet' } };

        const [booking, block] = await Promise.all([
          as(c.token).post('/v1/engine-bookings', line),
          as(dj.token).post('/v1/partner/calendar/block', { day: DAY, slot: 'night' }),
        ]);

        // The vendor's own calendar and the engine's reservations must agree: that evening is
        // either blocked or booked, not both. Both would mean a vendor sent to an event on a day
        // they had marked themselves unavailable.
        const blocked = [200, 201, 204].includes(block.status);
        const booked = booking.status === 201;
        expect({ round, blocked, booked }).not.toEqual({ round, blocked: true, booked: true });
        expect(blocked || booked).toBe(true);
      }
    }, 240_000);

    it('…and still does not when the block lands part-way through the booking', async () => {
      // Fired together, the block always finishes first: it is two statements, while a booking is
      // still pricing itself. The window that matters is the one *inside* the booking's
      // transaction — between its read of the vendor's calendar and the write of its reservation —
      // so the block is delayed by a little more each round to walk across it.
      const both: number[] = [];
      for (const delayMs of [5, 15, 25, 35, 50, 70, 95, 125]) {
        await t.reset();
        const dj = await vendor('9822222222', 'dj');
        const svc = (await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ night', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201)).body.id;
        const c = (await customers(1))[0];
        const line = { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '19:00'), endsAt: at(DAY, '22:00'), answers: { occasion: 'sangeet' } };

        const [booking, block] = await Promise.all([
          as(c.token).post('/v1/engine-bookings', line),
          new Promise((r) => setTimeout(r, delayMs)).then(() => as(dj.token).post('/v1/partner/calendar/block', { day: DAY, slot: 'night' })),
        ]);

        const blocked = [200, 201, 204].includes((block as { status: number }).status);
        const booked = booking.status === 201;
        if (blocked && booked) both.push(delayMs);
        expect(blocked || booked).toBe(true);
      }
      expect(both).toEqual([]);
    }, 240_000);
  });

  // ============================================================
  // 7. Payment ↔ booking consistency
  // ============================================================

  describe('7. payment and booking consistency', () => {
    let v: { token: string; id: string };
    let chair: { id: string };

    beforeEach(async () => {
      v = await vendor('9811111111', 'tent');
      const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
        .find((c) => c.key === 'furniture')!.id;
      chair = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
      }).expect(201)).body;
    });

    const rentalBody = async (eventId: string, qty: number) => ({
      eventId,
      serviceId: (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id,
      startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId: chair.id, qty }],
    });
    /** Booked and accepted, with an open order waiting for the advance. */
    const awaitingPayment = async (c: { token: string; eventId: string }, qty = 40) => {
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, qty)).expect(201)).body.id as string;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      const order = (await as(c.token).post(`/v1/bookings/${id}/pay`).expect(200)).body;
      return { id, order };
    };
    /** A signed Razorpay `payment.captured` delivery; `eventId` is the provider's delivery id. */
    const capturedHook = (orderId: string, paymentId: string, amount: number, eventId?: string) => {
      const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, status: 'captured' } } } });
      const req = t.http().post('/v1/payments/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', FakeGateway.signWebhook(body));
      return (eventId ? req.set('X-Razorpay-Event-Id', eventId) : req).send(body);
    };
    const paidRows = (id: string) => countRows(`SELECT 1 FROM payments WHERE booking_id = $1 AND status = 'paid'`, [id]);

    it('five deliveries of the same capture, each with its own provider event id, credit once', async () => {
      const c = (await customers(1))[0];
      const { id, order } = await awaitingPayment(c);

      const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
        capturedHook(order.orderId, 'pay_hook_0001', order.amountPaise, `evt_${i}`)));

      results.forEach((r) => expect(r.status).toBe(200));
      expect(await statusOf(id)).toBe('confirmed');
      expect(await paidRows(id)).toBe(1);
      expect(await countRows(`SELECT 1 FROM notifications WHERE kind = 'booking_confirmed'`)).toBe(2); // customer + vendor
      expect(gateway.refunds).toEqual([]);
    }, 120_000);

    it('the app\'s verify, the webhook and the reconcile job all landing at once confirm once', async () => {
      const c = (await customers(1))[0];
      const { id, order } = await awaitingPayment(c);
      const paymentId = 'pay_three_ways';
      // The provider has the money, so reconciliation would find it too.
      gateway.captured.set(order.orderId, { paymentId, amountPaise: order.amountPaise });

      await Promise.all([
        as(c.token).post(`/v1/bookings/${id}/pay/verify`, { razorpayOrderId: order.orderId, razorpayPaymentId: paymentId, razorpaySignature: FakeGateway.sign(order.orderId, paymentId) }),
        capturedHook(order.orderId, paymentId, order.amountPaise, 'evt_three_ways'),
        t.app.get(PaymentEventsService).reconcile(),
      ]);

      expect(await statusOf(id)).toBe('confirmed');
      expect(await paidRows(id)).toBe(1);
      expect(gateway.refunds).toEqual([]);
      expect(await countRows(`SELECT 1 FROM notifications WHERE kind = 'booking_confirmed'`)).toBe(2);
    }, 120_000);

    it('a payment that succeeded while the app never heard back is confirmed once, and verify agrees', async () => {
      const c = (await customers(1))[0];
      const { id, order } = await awaitingPayment(c);
      const paymentId = 'pay_slow_phone';

      // The phone died on the checkout screen; only the webhook came.
      await capturedHook(order.orderId, paymentId, order.amountPaise, 'evt_slow_phone').expect(200);
      expect(await statusOf(id)).toBe('confirmed');

      // The app comes back minutes later and finally sends its verify for the same payment.
      await as(c.token).post(`/v1/bookings/${id}/pay/verify`, { razorpayOrderId: order.orderId, razorpayPaymentId: paymentId, razorpaySignature: FakeGateway.sign(order.orderId, paymentId) }).expect(200);

      expect(await statusOf(id)).toBe('confirmed');
      expect(await paidRows(id)).toBe(1);
      expect(gateway.refunds).toEqual([]);
      // Asking to pay again is refused rather than charging a second time.
      expect((await as(c.token).post(`/v1/bookings/${id}/pay`)).status).toBe(409);
    }, 120_000);

    it('a capture arriving after the booking was cancelled refunds it and does not revive the booking', async () => {
      const c = (await customers(1))[0];
      const { id, order } = await awaitingPayment(c, 100);
      await as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' }).expect(200);
      expect(await statusOf(id)).toBe('cancelled_by_customer');

      await capturedHook(order.orderId, 'pay_after_cancel', order.amountPaise, 'evt_after_cancel').expect(200);

      expect(await statusOf(id)).toBe('cancelled_by_customer');
      expect(gateway.refunds).toEqual([{ paymentId: 'pay_after_cancel', amountPaise: order.amountPaise }]);
      // Cancelled means released: the money coming late must not take the stock back.
      expect(await itemHeld(chair.id)).toBe(0);
    }, 120_000);

    it('a capture and a cancellation at the same moment end up confirmed-then-refunded or cancelled-and-refunded', async () => {
      for (let i = 0; i < 4; i++) {
        await t.reset();
        gateway.refunds.length = 0;
        v = await vendor('9811111111', 'tent');
        const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
          .find((c) => c.key === 'furniture')!.id;
        chair = (await as(v.token).post('/v1/partner/inventory', {
          name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 100, depositPaise: 500, damagePaise: 30_000,
        }).expect(201)).body;
        const c = (await customers(1))[0];
        const { id, order } = await awaitingPayment(c, 100);

        await Promise.all([
          capturedHook(order.orderId, `pay_vs_cancel_${i}`, order.amountPaise, `evt_vs_cancel_${i}`),
          as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Plan changed' }),
        ]);

        // Whichever landed first, the booking ends cancelled: a capture cannot revive it, and a
        // cancellation that lost the race still cancels the booking the capture had just confirmed.
        expect(await statusOf(id)).toBe('cancelled_by_customer');
        expect(await itemHeld(chair.id)).toBe(0);
        // The customer paid once (one `advance` row), and was refunded once, for no more than that.
        expect(await countRows(`SELECT 1 FROM payments WHERE booking_id = $1 AND type <> 'refund'`, [id])).toBe(1);
        expect(gateway.refunds).toHaveLength(1);
        expect(gateway.refunds[0].paymentId).toBe(`pay_vs_cancel_${i}`);
        expect(gateway.refunds[0].amountPaise).toBeLessThanOrEqual(order.amountPaise);
        // Refunding the advance twice would show up as more going out than the customer put in.
        const out = (await t.db.one<{ n: number }>(t.db,
          `SELECT COALESCE(sum(amount_paise), 0)::int AS n FROM refunds WHERE booking_id = $1`, [id]))!.n;
        expect(out).toBeLessThanOrEqual(order.amountPaise);
      }
    }, 240_000);

    it('a capture for the wrong amount confirms nothing and raises an alert', async () => {
      const c = (await customers(1))[0];
      const { id, order } = await awaitingPayment(c);

      await capturedHook(order.orderId, 'pay_short', order.amountPaise - 100, 'evt_short').expect(200);

      expect(await statusOf(id)).toBe('accepted');
      expect(await paidRows(id)).toBe(0);
      expect(await countRows(`SELECT 1 FROM system_alerts WHERE kind = 'payment_amount_mismatch'`)).toBe(1);
      expect(gateway.refunds).toEqual([]);
    }, 120_000);

    it('a cart order being re-opened while its capture lands does not deadlock, and the money lands once', async () => {
      const c = (await customers(1))[0];
      const items = [await rentalBody(c.eventId, 20), await rentalBody(c.eventId, 15)];
      const checkout = (await as(c.token).post('/v1/checkouts', { items }).expect(201)).body;
      for (const b of checkout.bookings) await as(v.token).post(`/v1/partner/bookings/${b.id}/accept`).expect(200);
      const order = (await as(c.token).post(`/v1/checkouts/${checkout.id}/pay`).expect(200)).body;
      const deadlocksBefore = await deadlocks();

      // The customer taps "Pay together" again at the very moment the first order is captured.
      // `startCheckoutPayment` locks the checkout and its bookings; `paymentCaptured` locks the
      // payment order and the same bookings. Taken in opposite orders these two make a cycle, and
      // Postgres breaks a cycle by killing one of them — a 500 on a payment screen, with the
      // customer's money already in flight. Several taps, to give it every chance.
      const [again1, again2, again3, hook] = await Promise.all([
        as(c.token).post(`/v1/checkouts/${checkout.id}/pay`),
        as(c.token).post(`/v1/checkouts/${checkout.id}/pay`),
        as(c.token).post(`/v1/checkouts/${checkout.id}/pay`),
        capturedHook(order.orderId, 'pay_cart_race', order.amountPaise, 'evt_cart_race'),
      ]);

      expect(hook.status).toBe(200);
      // Postgres' own count, so this cannot pass by the race simply not happening to fire.
      expect(await deadlocks()).toBe(deadlocksBefore);
      // A deadlock surfaces as a 500 here; being too late to pay is a plain 409.
      for (const again of [again1, again2, again3]) expect([200, 409]).toContain(again.status);
      // Whatever the order of events, each booking is paid for at most once.
      for (const b of checkout.bookings) expect(await paidRows(b.id)).toBeLessThanOrEqual(1);
      const paidOrders = await countRows(`SELECT 1 FROM payment_orders WHERE checkout_id = $1 AND status = 'paid'`, [checkout.id]);
      expect(paidOrders).toBe(1);
    }, 120_000);

    it('a delayed capture for a checkout whose bookings expired refunds every share', async () => {
      const c = (await customers(1))[0];
      const items = [await rentalBody(c.eventId, 20), await rentalBody(c.eventId, 15)];
      const checkout = (await as(c.token).post('/v1/checkouts', { items }).expect(201)).body;
      for (const b of checkout.bookings) await as(v.token).post(`/v1/partner/bookings/${b.id}/accept`).expect(200);
      const order = (await as(c.token).post(`/v1/checkouts/${checkout.id}/pay`).expect(200)).body;

      // Nobody paid in time; the sweep expired the lot and gave the stock back.
      await t.db.query(`UPDATE bookings SET pay_by = now() - interval '1 minute' WHERE group_id = $1`, [checkout.id]);
      await bookings.sweep();
      expect(await itemHeld(chair.id)).toBe(0);

      // The provider's webhook finally arrives.
      await capturedHook(order.orderId, 'pay_cart_late', order.amountPaise, 'evt_cart_late').expect(200);

      for (const b of checkout.bookings) expect(await statusOf(b.id)).toBe('expired');
      // One order, but the money went in as a share per booking, so it comes back the same way.
      expect(gateway.refunds.every((r) => r.paymentId === 'pay_cart_late')).toBe(true);
      expect(gateway.refunds.reduce((sum, r) => sum + r.amountPaise, 0)).toBe(order.amountPaise);
      expect(gateway.refunds).toHaveLength(checkout.bookings.length);
      expect(await itemHeld(chair.id)).toBe(0);
    }, 120_000);
  });
});
