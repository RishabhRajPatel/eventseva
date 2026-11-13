// A vendor blocking a day while a customer is part-way through booking their team.
//
// P0 pass 2 §6 risk 2 left this closed "only by a foreign-key lock": `checkVendorCalendar` reads
// `availability` without locking anything, and `BookingsService.block` takes the vendor row FOR
// UPDATE, so the two were said to serialise because inserting the booking takes FOR KEY SHARE on
// the parent `vendors` row and that conflicts.
//
// The conflict is real, but it happens at the INSERT — several statements *after* the calendar has
// already been read. That only orders the two transactions; it does not make the earlier read
// valid. These tests pin down which of the two interleavings is actually safe:
//
//   booking locks first  → block waits, sees the booking, and is refused.         (safe)
//   block locks first    → the booking's INSERT waits, block commits, and the
//                          booking carries on with the calendar it read before.   (the hole)
//
// `apps/backend/AGENTS.md`: "Take locks in a consistent order … or two paths will deadlock."
// `BookingsService.request` takes the vendor row explicitly and early for exactly this reason; the
// engine path is the one that does not.
import { todayIst } from '../src/bookings/booking.rules';
import { createTestApp, restoreLiveCategories, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(12);

describe('a vendor blocking a day while a booking is in flight', () => {
  let t: TestApp;
  let cityId: number;

  beforeAll(async () => {
    t = await createTestApp();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  const restore = () => restoreLiveCategories(t.db);
  afterAll(async () => {
    await restore();
    await t.app.close();
  });
  beforeEach(() => t.reset());
  afterEach(restore);

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  const setup = async () => {
    const token = (await t.login('9811111111', 'partner')).body.accessToken;
    await t.db.query(`UPDATE categories SET is_active = true WHERE slug = 'dj'`);
    const cat = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: 'DJ Raja', categoryId: cat, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [id]);
    const svc = (await as(token).post('/v1/partner/engine-services', { title: 'Sound + lights', pricing: { model: 'hourly', ratePaise: 40_000 } }).expect(201)).body.id;
    const ct = (await t.login('9833333333')).body.accessToken;
    const eventId = (await as(ct).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId }).expect(201)).body.id;
    return { vendor: { token, id }, customer: { token: ct, eventId }, svc };
  };

  const booking = (s: Awaited<ReturnType<typeof setup>>) => ({
    eventId: s.customer.eventId,
    serviceId: s.svc,
    startsAt: at(DAY, '19:00'),
    endsAt: at(DAY, '22:00'),
    answers: { occasion: 'sangeet' },
  });

  const bookingsFor = async (vendorId: string) =>
    (await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM bookings WHERE vendor_id = $1 AND status NOT IN ('rejected', 'expired')`, [vendorId]))!.n;

  const blocked = async (vendorId: string) =>
    (await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM availability WHERE vendor_id = $1 AND status = 'blocked'`, [vendorId]))!.n;

  /**
   * The vendor's crew row is made on demand, by the first engine booking that needs it
   * (`EngineService.crewOf`). That INSERT takes FOR KEY SHARE on `vendors` for its foreign key —
   * before the calendar is read — so a vendor's *first* booking is serialised against `block()` by
   * accident and the window never opens. Every booking after it finds the crew already there,
   * inserts nothing, and reaches the calendar with no lock held at all.
   *
   * So the race has to be run on a vendor who has been booked once before, or it proves nothing.
   */
  const warmCrew = async (s: Awaited<ReturnType<typeof setup>>) => {
    const other = inDays(20);
    const eventId = (await as(s.customer.token).post('/v1/events', { title: 'Later', eventType: 'wedding', eventDate: other, cityId }).expect(201)).body.id;
    await as(s.customer.token)
      .post('/v1/engine-bookings', { ...booking(s), eventId, startsAt: at(other, '19:00'), endsAt: at(other, '22:00') })
      .expect(201);
    expect(await t.db.one(t.db, `SELECT 1 FROM resources WHERE vendor_id = $1 AND kind = 'crew'`, [s.vendor.id])).toBeTruthy();
  };

  it('the block wins the vendor row first, and the booking is still refused', async () => {
    const s = await setup();
    await warmCrew(s);
    // Stand in for `block()` at the exact moment it matters: it holds the vendor row FOR UPDATE and
    // has not yet committed its row in `availability`. Driving it from here rather than through the
    // endpoint is what makes the interleaving deterministic instead of a matter of milliseconds.
    let lockTaken: () => void;
    const taken = new Promise<void>((r) => { lockTaken = r; });
    let finish: () => void;
    const mayFinish = new Promise<void>((r) => { finish = r; });

    const blocker = t.db.tx(async (client) => {
      await client.query('SELECT id FROM vendors WHERE id = $1 FOR UPDATE', [s.vendor.id]);
      lockTaken();
      await mayFinish;
      await client.query(`INSERT INTO availability (vendor_id, day, slot, status) VALUES ($1, $2, 'full', 'blocked')`, [s.vendor.id, DAY]);
    });

    await taken;
    // `.then()` is what makes supertest actually send. Holding the request object without it leaves
    // the request unsent until it is awaited — which here would be *after* the block commits, so
    // the two would never overlap and this test would pass having raced nothing at all.
    const request = as(s.customer.token).post('/v1/engine-bookings', booking(s)).then((r) => r);

    // Not a sleep. A fixed wait here is the difference between a test and a coin toss: release the
    // block too early and the booking has not read the calendar yet, so the two never overlap and
    // the test passes without ever having raced anything. So wait until Postgres itself says the
    // booking's transaction is stuck on a lock, which is the state this test is about.
    const waiting = async () => (await t.db.one<{ n: number }>(
      t.db,
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
    ))!.n;
    const until = Date.now() + 5000;
    while (!(await waiting()) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    // If nothing ever waited, the booking got all the way through without touching the vendor row,
    // and whatever this test then observes is not evidence of anything.
    expect(await waiting()).toBeGreaterThan(0);
    finish!();
    await blocker;
    const res = await request;

    // The day is blocked, so the booking must not stand — whichever of the two got there first.
    expect(await blocked(s.vendor.id)).toBe(1);
    expect(res.status).toBe(409);
    // Only the warm-up booking on the other day survives; nothing was taken on the blocked day.
    expect(await bookingsFor(s.vendor.id)).toBe(1);
    expect(await t.db.one(t.db, `SELECT 1 FROM bookings WHERE vendor_id = $1 AND day = $2`, [s.vendor.id, DAY])).toBeFalsy();
  });

  it('the booking gets there first, and the block is refused instead', async () => {
    // The other order, which was always safe: the booking's row exists, so `assertSlotFree` sees it.
    const s = await setup();
    await as(s.customer.token).post('/v1/engine-bookings', booking(s)).expect(201);
    const res = await as(s.vendor.token).post('/v1/partner/calendar/block', { day: DAY, slot: 'full' });
    expect(res.status).toBe(409);
    expect(await blocked(s.vendor.id)).toBe(0);
    expect(await bookingsFor(s.vendor.id)).toBe(1);
  });

  it('a block on a day nobody booked still goes through', async () => {
    // So the ordering above cannot be "safe" by simply refusing every block.
    const s = await setup();
    await as(s.vendor.token).post('/v1/partner/calendar/block', { day: inDays(13), slot: 'full' }).expect(204);
    expect(await blocked(s.vendor.id)).toBe(1);
  });

  it('neither path leaves the database deadlocking', async () => {
    const s = await setup();
    const before = (await t.db.one<{ n: number }>(t.db, `SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`))!.n;
    // Both orders, several times, with the stagger walked across the window.
    for (let i = 0; i < 6; i++) {
      await t.reset();
      const r = await setup();
      const results = await Promise.allSettled([
        as(r.customer.token).post('/v1/engine-bookings', booking(r)),
        new Promise((res) => setTimeout(res, i * 5)).then(() => as(r.vendor.token).post('/v1/partner/calendar/block', { day: DAY, slot: 'full' })),
      ]);
      const codes = results.map((x) => (x.status === 'fulfilled' ? (x.value as { status: number }).status : 500));
      // Never a 5xx, and never both.
      expect(codes.every((c) => c < 500)).toBe(true);
      // 201 is the booking, 204 the block: at most one of the two may have taken the day.
      expect(codes.filter((c) => c === 201 || c === 204).length).toBeLessThanOrEqual(1);
    }
    const after = (await t.db.one<{ n: number }>(t.db, `SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`))!.n;
    expect(after).toBe(before);
    expect(s).toBeTruthy();
  });
});
