// Pool totals that are a count of real things, and what happens when that count shrinks under a
// booking that is already holding a place in the pool.
//
// This is the half of P0 pass 2's §6 risk 1 that turned out not to be a product question. BUG-2
// fixed the rental case: `holdPool` compared against a total worked out while pricing, and a vendor
// cutting stock in between oversold the item. The staff and driver pools have the same shape —
// their total is `count(*) FROM resources WHERE status = 'active' AND verification IN
// ('approved', 'not_required')`, a count of people the vendor actually has — but `poolTotal` only
// re-reads `item:` pools, so they were left with the number they were priced with.
//
// They are worse off than stock in one way. A vendor cutting stock is stopped by
// `InventoryService.update`'s committed-holds check (STOCK_COMMITTED), so only the race got through.
// Standing a worker down is stopped by `assertNoBookingsAhead`, which counts rows in `reservations`
// for that resource id — and a pooled booking never writes one. It takes a place in
// `capacity_holds` keyed `staff:<kind>:<vendor>`, tied to no particular person. So the guard looks
// straight past the booking and the vendor is let through with no race at all.
import { todayIst } from '../src/bookings/booking.rules';
import { createTestApp, restoreLiveCategories, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(12);

describe('pool totals that can shrink under a booking', () => {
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
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  const vendor = async (phone: string, slug: string) => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    await t.db.query(`UPDATE categories SET is_active = true WHERE slug = $1`, [slug]);
    const cat = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: `${slug} ${phone.slice(-3)}`, categoryId: cat, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [id]);
    return { token, id };
  };

  const customer = async (phone: string) => {
    const token = (await t.login(phone)).body.accessToken;
    const e = (await as(token).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId }).expect(201)).body;
    return { token, eventId: e.id as string };
  };

  /** A bartender vendor with `workers` waiters on the books and a service that draws on them. */
  const staffVendor = async (phone: string, workers: number) => {
    const v = await vendor(phone, 'bartender');
    const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Waiters', pricing: { model: 'hourly', ratePaise: 30_000 } }).expect(201)).body.id as string;
    const ids: string[] = [];
    for (let i = 0; i < workers; i++) {
      ids.push((await as(v.token).post('/v1/partner/resources', { kind: 'staff', name: `Worker ${i + 1}`, attributes: { role: 'waiter' } }).expect(201)).body.id);
    }
    return { ...v, svc, staff: ids };
  };

  const shift = (eventId: string, serviceId: string, n: number) => ({
    eventId,
    serviceId,
    startsAt: at(DAY, '18:00'),
    endsAt: at(DAY, '23:00'),
    quantity: n,
  });

  /** Workers held for that shift, against workers the vendor can actually send. */
  const staffing = async (vendorId: string) => {
    const held = await t.db.one<{ n: number }>(
      t.db,
      `SELECT COALESCE(sum(qty), 0)::int AS n FROM capacity_holds
        WHERE pool_key = $1 AND (status = 'active' OR (status = 'hold' AND expires_at > now()))`,
      [`staff:staff:${vendorId}`], // bartender's template staffKind is "staff"

    );
    const have = await t.db.one<{ n: number }>(
      t.db,
      `SELECT count(*)::int AS n FROM resources
        WHERE vendor_id = $1 AND kind = 'staff' AND status = 'active' AND verification IN ('approved', 'not_required')`,
      [vendorId],
    );
    return { held: held!.n, have: have!.n };
  };

  it('a worker committed to a shift cannot be deleted out from under it', async () => {
    const v = await staffVendor('9811111111', 3);
    const a = await customer('9833333333');
    await as(a.token).post('/v1/engine-bookings', shift(a.eventId, v.svc, 3)).expect(201);
    expect(await staffing(v.id)).toEqual({ held: 3, have: 3 });

    // Before the fix this answered 204: `assertNoBookingsAhead` looks in `reservations`, and the
    // booking above is in `capacity_holds`, tied to the pool rather than to any one of the three.
    const res = await as(v.token).del(`/v1/partner/resources/${v.staff[0]}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'RESOURCE_BOOKED' });
    expect(await staffing(v.id)).toEqual({ held: 3, have: 3 });
  });

  it('nor stood down by making them inactive', async () => {
    const v = await staffVendor('9811111111', 3);
    const a = await customer('9833333333');
    await as(a.token).post('/v1/engine-bookings', shift(a.eventId, v.svc, 3)).expect(201);

    const res = await as(v.token).patch(`/v1/partner/resources/${v.staff[0]}`, { status: 'inactive' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'RESOURCE_BOOKED' });
    expect(await staffing(v.id)).toEqual({ held: 3, have: 3 });
  });

  it('a worker nobody has booked can still be stood down', async () => {
    // The guard above must not seize up the ordinary case, or it would just be a different bug.
    const v = await staffVendor('9811111111', 3);
    const a = await customer('9833333333');
    await as(a.token).post('/v1/engine-bookings', shift(a.eventId, v.svc, 2)).expect(201);
    await as(v.token).del(`/v1/partner/resources/${v.staff[0]}`).expect(204);
    expect(await staffing(v.id)).toEqual({ held: 2, have: 2 });
  });

  // The other half of §6 risk 1: pool sizes the vendor *chooses* rather than counts. These keep the
  // figure each booking was priced with, which is only safe while they cannot be lowered underneath
  // the bookings already holding them.

  it('a vendor cannot cut their teams below the bookings those teams are already on', async () => {
    const v = await vendor('9811111111', 'dj');
    const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Sound + lights', pricing: { model: 'hourly', ratePaise: 40_000 }, rules: { maxConcurrent: 3 } }).expect(201)).body.id;
    const book = async (phone: string, start: string) => {
      const c = await customer(phone);
      await as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, start), endsAt: at(DAY, '23:00'), answers: { occasion: 'sangeet' } }).expect(201);
    };
    await book('9833333333', '18:00');
    await book('9844444444', '18:30');

    const res = await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { rules: { maxConcurrent: 1 } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'LIMIT_COMMITTED', committed: 2, limit: 1 });
    // Down to exactly what is booked is fine; it promises nothing it cannot keep.
    await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { rules: { maxConcurrent: 2 } }).expect(200);
  });

  it('nor their guest capacity below the guests already coming that day', async () => {
    const v = await vendor('9811111111', 'catering');
    const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Veg thali', pricing: { model: 'per_person', ratePaise: 45_000 }, rules: { capacity: 600 } }).expect(201)).body.id;
    const c = await customer('9833333333');
    await as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '19:00'), endsAt: at(DAY, '23:00'), guestCount: 400, answers: { menu: 'veg' } }).expect(201);

    const res = await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { rules: { capacity: 300 } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'LIMIT_COMMITTED', committed: 400 });
    await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { rules: { capacity: 400 } }).expect(200);
  });

  // The gap §1.6 of the readiness report left open: the same two numbers can also be set per rate
  // plan, and plan rules won. All plans of one service share the single pool `service:<id>`, so
  // "plan A: 3 teams, plan B: 1 team" gave one pool two different totals and the §1 guard — which
  // only ever sees `body.rules` — never ran. Decided: a pool size belongs to the service.

  it('a plan may not carry a pool size of its own', async () => {
    const v = await vendor('9811111111', 'dj');
    const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Sound + lights', pricing: { model: 'hourly', ratePaise: 40_000 }, rules: { maxConcurrent: 1 } }).expect(201)).body.id;
    const plans = [
      { id: 'basic', name: { en: 'Basic', hi: 'बेसिक' }, pricing: { model: 'hourly', ratePaise: 40_000 } },
      { id: 'premium', name: { en: 'Premium', hi: 'प्रीमियम' }, pricing: { model: 'hourly', ratePaise: 60_000 }, rules: { maxConcurrent: 5 } },
    ];
    const res = await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { plans });
    expect(res.status).toBe(400);
    expect(res.body.error.field).toBe('plans.1.rules.maxConcurrent');
    // The rest of a plan's rules are untouched: only the two pool sizes moved to the service.
    plans[1].rules = { leadTimeHours: 48 } as never;
    await as(v.token).patch(`/v1/partner/engine-services/${svc}`, { plans }).expect(200);
  });

  it('a plan saved with a pool size before that check cannot spend it', async () => {
    // Stored rows outlive a validation rule, so the booking path drops these keys too rather than
    // trusting that nothing in the table carries them.
    const v = await vendor('9811111111', 'dj');
    const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Sound + lights', pricing: { model: 'hourly', ratePaise: 40_000 }, rules: { maxConcurrent: 1 } }).expect(201)).body.id;
    await t.db.query(`UPDATE services SET plans = $2::jsonb WHERE id = $1`, [svc, JSON.stringify([
      { id: 'basic', name: { en: 'Basic', hi: 'बेसिक' }, pricing: { model: 'hourly', ratePaise: 40_000 } },
      { id: 'premium', name: { en: 'Premium', hi: 'प्रीमियम' }, pricing: { model: 'hourly', ratePaise: 60_000 }, rules: { maxConcurrent: 5 } },
    ])]);

    const book = async (phone: string, start: string) => {
      const c = await customer(phone);
      return as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, planId: 'premium', startsAt: at(DAY, start), endsAt: at(DAY, '23:00'), answers: { occasion: 'sangeet' } });
    };
    await book('9833333333', '18:00').then((r) => expect(r.status).toBe(201));
    const second = await book('9844444444', '18:30');
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({ code: 'NOT_AVAILABLE' });
  });

  it('a shift priced against four workers never holds four once one has gone', async () => {
    // The race BUG-2 fixed for stock, on the staff pool: the booking prices itself against the
    // count it read, and the vendor stands someone down while it is still deciding.
    for (let round = 0; round < 6; round++) {
      await t.reset();
      const v = await staffVendor('9811111111', 4);
      const a = await customer('9833333333');
      const [booking] = await Promise.all([
        as(a.token).post('/v1/engine-bookings', shift(a.eventId, v.svc, 4)),
        new Promise((r) => setTimeout(r, round * 4)).then(() => as(v.token).del(`/v1/partner/resources/${v.staff[0]}`)),
      ]);
      expect([201, 409]).toContain(booking.status);
      const { held, have } = await staffing(v.id);
      expect(held).toBeLessThanOrEqual(have);
    }
  });
});
