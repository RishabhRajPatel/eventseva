// Regression: a query sent to the pool from inside a transaction deadlocks the pool under load.
//
// Every booking prices itself inside one transaction, and while pricing it needs the platform
// settings (advance and commission percentages). When the settings cache is cold that read used to
// go to the pool — asking for a *second* connection while the first one is still held. Once as many
// bookings are in flight as the pool is wide, every connection is held by a transaction waiting for
// a connection that nobody can release. Nothing recovers it: each request waits out
// `connectionTimeoutMillis` (10 s) and answers 500.
//
// The cache is what hid this. It goes cold every 30 seconds (SETTINGS_TTL_MS), on every settings
// save, and on every deploy — so the test empties it deliberately rather than waiting for luck.
//
// The pool is made narrower than the burst on purpose: with DB_POOL_MAX = 4 and six simultaneous
// bookings the deadlock is certain, where at the default 10 it needs ten of them. Against the
// unfixed code every request in this test answers 500.
//
// That narrowing is set and put back around this suite alone. `process.env` is shared by every
// spec in a `--runInBand` process, so leaving it set would hand a four-connection pool to all the
// suites that run after this one.

import { todayIst } from '../src/bookings/booking.rules';
import { SettingsService } from '../src/admin/settings.service';
import { AppConfig, CONFIG } from '../src/config';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(20);
const NEXT = inDays(21);
const PHONES = ['9833333333', '9844444444', '9855555555', '9866666666', '9877777777', '9888888888'];

describe('a cold settings cache under a burst of bookings (connection-pool deadlock)', () => {
  let t: TestApp;
  let settings: SettingsService;
  let cityId: number;

  /** Whatever the rest of the run expects the pool to be, restored in afterAll. */
  let poolMaxBefore: string | undefined;

  beforeAll(async () => {
    poolMaxBefore = process.env.DB_POOL_MAX;
    process.env.DB_POOL_MAX = '4';
    t = await createTestApp();
    settings = t.app.get(SettingsService);
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(async () => {
    await t.app.close();
    if (poolMaxBefore === undefined) delete process.env.DB_POOL_MAX;
    else process.env.DB_POOL_MAX = poolMaxBefore;
  });
  beforeEach(() => t.reset());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  it('prices and books every one of them instead of deadlocking the pool', async () => {
    // The pool is 4 wide, and this burst is 6.
    expect(t.app.get<AppConfig>(CONFIG).dbPoolMax).toBe(4);

    const vToken = (await t.login('9811111111', 'partner')).body.accessToken;
    const tent = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'tent'`)).id;
    const vendorId = (await as(vToken).post('/v1/partner/vendor', { businessName: 'Shree Tent House', categoryId: tent, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [vendorId]);
    const furniture = ((await as(vToken).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
      .find((c) => c.key === 'furniture')!.id;
    const chair = (await as(vToken).post('/v1/partner/inventory', {
      name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty: 600, depositPaise: 500, damagePaise: 30_000,
    }).expect(201)).body;
    const serviceId = (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [vendorId]))!.id;

    const people = await Promise.all(PHONES.map(async (phone) => {
      const token = (await t.login(phone)).body.accessToken;
      const event = (await as(token).post('/v1/events', {
        title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId, venueAddress: 'Civil Lines', venueLat: 25.45, venueLng: 81.85,
      }).expect(201)).body;
      return { token, eventId: event.id as string };
    }));

    // Plenty of stock, so nothing here can be refused for being unavailable: the only thing under
    // test is whether six bookings can be priced at once.
    const body = (eventId: string) => ({ eventId, serviceId, startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId: chair.id, qty: 10 }] });

    settings.invalidate(); // a deploy, a settings save, or simply 30 seconds having passed
    const results = await Promise.all(people.map((c) => as(c.token).post('/v1/engine-bookings', body(c.eventId))));

    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
    const booked = await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM bookings WHERE status = 'requested'`);
    expect(booked!.n).toBe(6);
  }, 120_000);

  it('serves the settings from one read for the whole burst and keeps caching them', async () => {
    settings.invalidate();
    const before = await settings.get();
    // The cache is warm again, so the next caller — in a transaction or not — does no read at all.
    expect(await settings.get()).toBe(before);
    expect(await settings.inTx(t.db)).toBe(before);
  }, 60_000);
});
