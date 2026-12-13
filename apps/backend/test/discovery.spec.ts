// Comparing vendors, and the gallery people browse before they know what they want.
//
// The comparison's whole value is the availability column, so most of what is checked here is that
// the column tells the truth: a booked day reads as taken, a whole-day event collides with a
// morning booking, and a vendor nobody can see is reported as missing rather than quietly dropped.
// The gallery's risk is the opposite — a draft reaching a customer — so every read path is asked
// about an unpublished picture.
import { createTestApp, restoreLiveCategories, TestApp } from './helpers';

describe('discovery', () => {
  let t: TestApp;
  let cityId: number;

  beforeAll(async () => {
    t = await createTestApp();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  const restore = () => restoreLiveCategories(t.db);
  afterAll(async () => { await restore(); await t.app.close(); });
  beforeEach(() => t.reset());
  afterEach(restore);

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object = {}) => t.http().put(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    del: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  const vendor = async (phone: string, name: string, slug = 'dj') => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    await t.db.query(`UPDATE categories SET is_active = true WHERE slug = $1`, [slug]);
    const catId = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: name, categoryId: catId, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [id]);
    await as(token).post('/v1/partner/services', { title: `${name} package`, pricePaise: 50_000, unit: 'per_event' }).expect(201);
    return { token, id };
  };

  describe('vendor comparison', () => {
    it('puts several vendors in one answer and names the ids it could not find', async () => {
      const a = await vendor('9811111111', 'Sound A');
      const b = await vendor('9822222222', 'Sound B');
      const ghost = '00000000-0000-4000-8000-000000000000';

      const res = (await t.http().get(`/v1/compare/vendors?ids=${a.id},${b.id},${ghost}`).expect(200)).body;
      expect(res.items).toHaveLength(2);
      expect(res.missing).toEqual([ghost]);
      expect(res.items[0]).toMatchObject({ categorySlug: 'dj', verified: true, serviceCount: 1 });
      expect(res.items.map((i: { fromPaise: number }) => i.fromPaise)).toEqual([50_000, 50_000]);
    });

    it('says nothing about availability when no date was asked about', async () => {
      const a = await vendor('9811111111', 'Sound A');
      const res = (await t.http().get(`/v1/compare/vendors?ids=${a.id}`).expect(200)).body;
      expect(res.items[0].available).toBeNull();
      expect(res.day).toBeNull();
    });

    it('reads a booked day as taken, from the same table the booking engine writes', async () => {
      const a = await vendor('9811111111', 'Sound A');
      const b = await vendor('9822222222', 'Sound B');
      await t.db.query(`INSERT INTO availability (vendor_id, day, slot, status) VALUES ($1, '2027-03-10', 'full', 'booked')`, [a.id]);

      const res = (await t.http().get(`/v1/compare/vendors?ids=${a.id},${b.id}&day=2027-03-10`).expect(200)).body;
      const byId = Object.fromEntries(res.items.map((i: { id: string; available: boolean }) => [i.id, i.available]));
      expect(byId[a.id]).toBe(false);
      expect(byId[b.id]).toBe(true);
      expect(res.day).toBe('2027-03-10');
      expect(res.reserved).toBe(false);
    });

    it('a morning booking makes the vendor unavailable for a whole-day event', async () => {
      const a = await vendor('9811111111', 'Sound A');
      await t.db.query(`INSERT INTO availability (vendor_id, day, slot, status) VALUES ($1, '2027-03-10', 'day', 'booked')`, [a.id]);

      const whole = (await t.http().get(`/v1/compare/vendors?ids=${a.id}&day=2027-03-10&slot=full`).expect(200)).body;
      expect(whole.items[0].available).toBe(false);
      // …but the evening is still free, and the comparison must say so.
      const night = (await t.http().get(`/v1/compare/vendors?ids=${a.id}&day=2027-03-10&slot=night`).expect(200)).body;
      expect(night.items[0].available).toBe(true);
    });

    it('refuses more than four, and refuses nonsense ids', async () => {
      const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`).join(',');
      await t.http().get(`/v1/compare/vendors?ids=${ids}`).expect(400);
      await t.http().get('/v1/compare/vendors?ids=not-a-uuid').expect(400);
      await t.http().get('/v1/compare/vendors').expect(400);
    });

    it('leaves out a vendor who is not approved', async () => {
      const a = await vendor('9811111111', 'Sound A');
      await t.db.query(`UPDATE vendors SET status = 'pending' WHERE id = $1`, [a.id]);
      const res = (await t.http().get(`/v1/compare/vendors?ids=${a.id}`).expect(200)).body;
      expect(res.items).toHaveLength(0);
      expect(res.missing).toEqual([a.id]);
    });

    it('measures distance only when the event has a location', async () => {
      const a = await vendor('9811111111', 'Sound A');
      const without = (await t.http().get(`/v1/compare/vendors?ids=${a.id}`).expect(200)).body;
      expect(without.items[0].distanceKm).toBeNull();
      const withPin = (await t.http().get(`/v1/compare/vendors?ids=${a.id}&lat=25.45&lng=81.85`).expect(200)).body;
      expect(withPin.items[0].distanceKm).toBeGreaterThanOrEqual(0);
    });
  });

  describe('favourites (the shortlist that already existed)', () => {
    it('saves once however many times it is asked, and is the customer\'s own', async () => {
      const a = await vendor('9811111111', 'Sound A');
      const me = (await t.login('9833333333')).body.accessToken;
      const other = (await t.login('9844444444')).body.accessToken;

      await as(me).put(`/v1/shortlist/${a.id}`).expect(204);
      await as(me).put(`/v1/shortlist/${a.id}`).expect(204);
      expect((await t.db.one(t.db, 'SELECT count(*)::int AS n FROM shortlists'))!.n).toBe(1);

      expect((await as(me).get('/v1/shortlist').expect(200)).body.items).toHaveLength(1);
      expect((await as(other).get('/v1/shortlist').expect(200)).body.items).toHaveLength(0);

      await as(me).del(`/v1/shortlist/${a.id}`).expect(204);
      expect((await as(me).get('/v1/shortlist').expect(200)).body.items).toHaveLength(0);
    });
  });

  describe('inspiration gallery', () => {
    const picture = (over: object = {}) => ({
      categoryId: '', title: 'Marigold mandap', description: 'Open lawn, genda phool',
      publicId: 'eventseva/inspiration/abc', width: 1200, height: 800, tags: ['Marigold', 'Lawn'], ...over,
    });

    const categoryId = async (key = 'mandap') =>
      (await t.db.one<{ id: string }>(t.db, `SELECT id FROM inspiration_categories WHERE key = $1`, [key]))!.id;

    it('ships with headings, in the reader\'s language', async () => {
      const en = (await t.http().get('/v1/inspiration/categories').expect(200)).body.items;
      expect(en.map((c: { key: string }) => c.key)).toEqual(expect.arrayContaining(['mandap', 'stage', 'lighting']));
      const hi = (await t.http().get('/v1/inspiration/categories').set('Accept-Language', 'hi').expect(200)).body.items;
      expect(hi.find((c: { key: string }) => c.key === 'mandap').name).toBe('मंडप डिज़ाइन');
    });

    it('keeps drafts away from customers on every read path', async () => {
      const admin = await t.adminLogin('super');
      const created = (await as(admin).post('/v1/admin/inspiration', picture({ categoryId: await categoryId() })).expect(201)).body;
      expect(created.isPublished).toBe(false);

      expect((await t.http().get('/v1/inspiration').expect(200)).body.items).toHaveLength(0);
      await t.http().get(`/v1/inspiration/${created.id}`).expect(404);
      // Nor can it be saved, which would be a side door to the same picture.
      const me = (await t.login('9833333333')).body.accessToken;
      await as(me).put(`/v1/me/inspiration/${created.id}`).expect(404);

      await as(admin).patch(`/v1/admin/inspiration/${created.id}`, { isPublished: true }).expect(200);
      expect((await t.http().get('/v1/inspiration').expect(200)).body.items).toHaveLength(1);
      await t.http().get(`/v1/inspiration/${created.id}`).expect(200);
    });

    it('finds a picture by its words or its tags, and tags are matched case-insensitively', async () => {
      const admin = await t.adminLogin('super');
      const id = await categoryId();
      const mandap = (await as(admin).post('/v1/admin/inspiration', picture({ categoryId: id })).expect(201)).body;
      const stage = (await as(admin).post('/v1/admin/inspiration', picture({
        categoryId: await categoryId('stage'), title: 'Blue stage', description: 'Cool lights', tags: ['blue'],
      })).expect(201)).body;
      for (const x of [mandap, stage]) await as(admin).patch(`/v1/admin/inspiration/${x.id}`, { isPublished: true }).expect(200);

      expect((await t.http().get('/v1/inspiration?q=marigold').expect(200)).body.items).toHaveLength(1);
      // 'Marigold' was stored as a tag with a capital; the search must still find it.
      expect((await t.http().get('/v1/inspiration?q=lawn').expect(200)).body.items[0].title).toBe('Marigold mandap');
      expect((await t.http().get('/v1/inspiration?category=stage').expect(200)).body.items).toHaveLength(1);
      expect((await t.http().get('/v1/inspiration?q=nothinghere').expect(200)).body.items).toHaveLength(0);
    });

    it('pages a long gallery', async () => {
      const id = await categoryId();
      await t.db.query(
        `INSERT INTO inspiration_items (category_id, title, public_id, width, height, is_published)
         SELECT $1, 'Idea ' || g, 'p' || g, 100, 100, true FROM generate_series(1, 30) g`,
        [id],
      );
      const first = (await t.http().get('/v1/inspiration').expect(200)).body;
      expect(first.items).toHaveLength(24);
      expect(first.hasMore).toBe(true);
      const second = (await t.http().get('/v1/inspiration?page=2').expect(200)).body;
      expect(second.items).toHaveLength(6);
      expect(second.hasMore).toBe(false);
    });

    it('saves an idea once, keeps the latest note, and is nobody else\'s', async () => {
      const admin = await t.adminLogin('super');
      const item = (await as(admin).post('/v1/admin/inspiration', picture({ categoryId: await categoryId() })).expect(201)).body;
      await as(admin).patch(`/v1/admin/inspiration/${item.id}`, { isPublished: true }).expect(200);

      const me = (await t.login('9833333333')).body.accessToken;
      const other = (await t.login('9844444444')).body.accessToken;

      await as(me).put(`/v1/me/inspiration/${item.id}`, { note: 'Show this to mummy' }).expect(200);
      await as(me).put(`/v1/me/inspiration/${item.id}`, { note: 'Ask for white flowers' }).expect(200);
      expect((await t.db.one(t.db, 'SELECT count(*)::int AS n FROM inspiration_saves'))!.n).toBe(1);

      const mine = (await as(me).get('/v1/me/inspiration').expect(200)).body.items;
      expect(mine).toHaveLength(1);
      expect(mine[0].note).toBe('Ask for white flowers');
      expect((await as(other).get('/v1/me/inspiration').expect(200)).body.items).toHaveLength(0);

      await as(other).del(`/v1/me/inspiration/${item.id}`).expect(404);
      await as(me).del(`/v1/me/inspiration/${item.id}`).expect(204);
    });

    it('needs a login to save anything', async () => {
      await t.http().get('/v1/me/inspiration').expect(401);
      await t.http().put('/v1/me/inspiration/00000000-0000-4000-8000-000000000000').expect(401);
    });
  });

  describe('only a super admin writes gallery content', () => {
    it('refuses every other role, and the public entirely', async () => {
      const id = await (async () => (await t.db.one<{ id: string }>(t.db, `SELECT id FROM inspiration_categories WHERE key = 'mandap'`))!.id)();
      const body = { categoryId: id, title: 'X', publicId: 'p', width: 10, height: 10 };

      for (const role of ['verifier', 'support', 'finance']) {
        const token = await t.adminLogin(role, `${role}-gallery@eventseva.test`);
        await as(token).post('/v1/admin/inspiration', body).expect(403);
        await as(token).get('/v1/admin/inspiration').expect(403);
      }
      const customer = (await t.login('9833333333')).body.accessToken;
      await as(customer).post('/v1/admin/inspiration', body).expect(401);
      await t.http().post('/v1/admin/inspiration').send(body).expect(401);

      const admin = await t.adminLogin('super');
      await as(admin).post('/v1/admin/inspiration', body).expect(201);
    });

    it('an upload signature is scoped to the gallery folder', async () => {
      const admin = await t.adminLogin('super');
      const signed = (await as(admin).post('/v1/admin/inspiration/uploads/sign').expect(200)).body;
      expect(signed.params.folder).toBe('eventseva/inspiration');
      expect(signed.signature).toEqual(expect.any(String));
    });

    it('rejects a picture filed under a heading that does not exist', async () => {
      const admin = await t.adminLogin('super');
      const res = await as(admin).post('/v1/admin/inspiration', {
        categoryId: '00000000-0000-4000-8000-000000000000', title: 'X', publicId: 'p', width: 10, height: 10,
      }).expect(400);
      expect(res.body.error.code).toBe('CATEGORY_NOT_FOUND');
    });
  });
});
