// A vendor's own report: who looked, who asked, who booked, and what it came to.
//
// Views are the only part of this that had to be recorded rather than counted, so most of what is
// checked here is that the recording is honest — a miss is not a view, one person refreshing is one
// person, and two people are two — and that the report keys every number off the day the thing
// happened rather than the day of the event.
import { BookingsService } from '../src/bookings/bookings.service';
import { todayIst } from '../src/bookings/booking.rules';
import { VendorViewsService, VIEW_RETENTION_DAYS } from '../src/analytics/vendor-views.service';
import { createTestApp, restoreLiveCategories, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(12);

describe('vendor analytics', () => {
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

  const vendor = async (phone: string, slug = 'dj') => {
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

  /**
   * Opening a vendor's public profile, as a named browser. Every test shares one address, so the
   * browser is what tells one viewer from another here.
   *
   * The view is written after the response goes out, so each call waits for it. Without that, "open
   * the page, then count the rows" is a race that passes most of the time, which is worse than
   * failing.
   */
  const look = async (vendorId: string, browser: string, status = 200) => {
    await t.http().get(`/v1/vendors/${vendorId}`).set('User-Agent', browser).expect(status);
    await t.app.get(VendorViewsService).flush();
  };

  const report = async (token: string, query = '') => (await as(token).get(`/v1/partner/analytics${query}`).expect(200)).body;

  const views = async (vendorId: string) =>
    (await t.db.one<{ rows: number; hits: number }>(
      t.db,
      `SELECT count(*)::int AS rows, COALESCE(sum(hits), 0)::int AS hits FROM vendor_views WHERE vendor_id = $1`,
      [vendorId],
    ))!;

  describe('recording a view', () => {
    it('counts a person once a day however often they come back', async () => {
      const v = await vendor('9811111111');
      await look(v.id, 'Chrome');
      await look(v.id, 'Chrome');
      await look(v.id, 'Chrome');
      // One row is one person; `hits` is how many times they opened it.
      expect(await views(v.id)).toEqual({ rows: 1, hits: 3 });
      expect((await report(v.token)).views).toEqual({ views: 3, viewerDays: 1 });
    });

    it('two different viewers are two', async () => {
      const v = await vendor('9811111111');
      await look(v.id, 'Chrome');
      await look(v.id, 'Firefox');
      expect(await views(v.id)).toEqual({ rows: 2, hits: 2 });
      expect((await report(v.token)).views).toEqual({ views: 2, viewerDays: 2 });
    });

    it('a profile that is not there is a miss, not a view', async () => {
      const v = await vendor('9811111111');
      await t.http().get('/v1/vendors/11111111-1111-1111-1111-111111111111').set('User-Agent', 'Chrome').expect(404);
      await t.app.get(VendorViewsService).flush();
      expect(await views(v.id)).toEqual({ rows: 0, hits: 0 });
    });

    it('one vendor cannot see another vendor in their numbers', async () => {
      const a = await vendor('9811111111');
      const b = await vendor('9822222222', 'catering');
      await look(a.id, 'Chrome');
      await look(a.id, 'Firefox');
      await look(b.id, 'Chrome');
      expect((await report(a.token)).views).toEqual({ views: 2, viewerDays: 2 });
      expect((await report(b.token)).views).toEqual({ views: 1, viewerDays: 1 });
    });

    it('a view that cannot be written does not fail the page', async () => {
      const v = await vendor('9811111111');
      // The profile has already been read by the time the view is counted, so a broken write must
      // cost the customer nothing. Dropping the table is the bluntest possible version of broken.
      await t.db.query('ALTER TABLE vendor_views RENAME TO vendor_views_hidden');
      try {
        // 200, with the write failing behind it. `look` waits for that write, so this is not a
        // race that happens to come out right.
        await look(v.id, 'Chrome');
      } finally {
        await t.db.query('ALTER TABLE vendor_views_hidden RENAME TO vendor_views');
      }
      expect(await views(v.id)).toEqual({ rows: 0, hits: 0 });
      // And the next one, once it can be written, still counts.
      await look(v.id, 'Chrome');
      expect(await views(v.id)).toEqual({ rows: 1, hits: 1 });
    });
  });

  describe('the report', () => {
    it('counts an enquiry the customer opened, and not one the vendor did', async () => {
      const v = await vendor('9811111111');
      const c = await customer('9833333333');
      const conv = (await as(c.token).post('/v1/conversations', { vendorId: v.id }).expect(201)).body.id;
      // A conversation with no message from the customer is not yet an enquiry: `conversations`
      // keeps only `last_message_at`, so the first customer message is where the date comes from.
      expect((await report(v.token)).enquiries).toBe(0);

      // Nor is one the vendor opened by writing first — otherwise a vendor could run their own
      // enquiry count up by messaging people, and the funnel below would be measuring itself.
      await as(v.token).post(`/v1/conversations/${conv}/messages`, { body: 'Namaste, koi help chahiye?' }).expect(201);
      expect((await report(v.token)).enquiries).toBe(0);

      await as(c.token).post(`/v1/conversations/${conv}/messages`, { body: 'DJ ka rate kya hai?' }).expect(201);
      expect((await report(v.token)).enquiries).toBe(1);
    });

    it('counts bookings and money by the day they were made', async () => {
      const v = await vendor('9811111111');
      const svc = (await as(v.token).post('/v1/partner/engine-services', { title: 'Sound + lights', pricing: { model: 'hourly', ratePaise: 40_000 } }).expect(201)).body.id;
      const c = await customer('9833333333');
      await as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: svc, startsAt: at(DAY, '18:00'), endsAt: at(DAY, '23:00'), answers: { occasion: 'sangeet' } }).expect(201);

      const r = await report(v.token);
      // Made today, for an event twelve days out: it is in today's window, and the event day is
      // what /v1/partner/earnings keys off instead.
      expect(r.bookings).toMatchObject({ made: 1, requested: 1, confirmed: 0 });
      expect(r.moneyBasis).toBe('booked');
      expect(r.daily.at(-1)).toMatchObject({ day: todayIst(), bookings: 1 });
      expect(r.daily).toHaveLength(30);
    });

    it('the funnel divides each step by the one before it, and says nothing when it cannot', async () => {
      const v = await vendor('9811111111');
      const empty = await report(v.token);
      expect(empty.funnel).toMatchObject({ viewerDays: 0, enquiries: 0, bookings: 0, enquiryPercent: null, bookingPercent: null });

      await look(v.id, 'Chrome');
      await look(v.id, 'Firefox');
      const c = await customer('9833333333');
      const conv = (await as(c.token).post('/v1/conversations', { vendorId: v.id }).expect(201)).body.id;
      await as(c.token).post(`/v1/conversations/${conv}/messages`, { body: 'Rate?' }).expect(201);

      const r = await report(v.token);
      expect(r.funnel).toMatchObject({ viewerDays: 2, enquiries: 1, enquiryPercent: 50 });
    });

    it('refuses a range that is backwards, in the future, or longer than a year', async () => {
      const v = await vendor('9811111111');
      const bad = (q: string) => as(v.token).get(`/v1/partner/analytics${q}`).expect(400);
      expect((await bad(`?from=${inDays(-1)}&to=${inDays(-5)}`)).body.error.field).toBe('from');
      expect((await bad(`?to=${inDays(1)}`)).body.error.field).toBe('to');
      expect((await bad(`?from=${inDays(-400)}&to=${todayIst()}`)).body.error.field).toBe('from');
      // A year and a day is the most that is allowed, so last November fits beside this one.
      await as(v.token).get(`/v1/partner/analytics?from=${inDays(-365)}&to=${todayIst()}`).expect(200);
    });

    it('a day with nothing on it is still a day', async () => {
      const v = await vendor('9811111111');
      const r = await report(v.token, `?from=${inDays(-6)}&to=${todayIst()}`);
      expect(r.daily).toHaveLength(7);
      expect(r.daily[0]).toEqual({ day: inDays(-6), viewers: 0, views: 0, enquiries: 0, bookings: 0 });
    });
  });

  describe('retention', () => {
    it('the sweep drops views past the window and keeps the rest', async () => {
      const v = await vendor('9811111111');
      await look(v.id, 'Chrome');
      await t.db.query(
        `INSERT INTO vendor_views (vendor_id, viewed_on, viewer_hash) VALUES ($1, $2, '\\x00'::bytea), ($1, $3, '\\x01'::bytea)`,
        [v.id, inDays(-(VIEW_RETENTION_DAYS + 1)), inDays(-(VIEW_RETENTION_DAYS - 1))],
      );
      expect((await views(v.id)).rows).toBe(3);

      expect(await t.app.get(BookingsService).sweep()).toMatchObject({ prunedViews: 1 });
      expect((await views(v.id)).rows).toBe(2);
      // And again, with nothing left to drop.
      expect(await t.app.get(VendorViewsService).prune()).toBe(0);
    });
  });
});
