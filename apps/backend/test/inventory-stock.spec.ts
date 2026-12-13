// Phase C — advanced inventory. Stock is five numbers that have to add up after every booking,
// dispatch, return, damage, cancellation and expiry, and a history that can account for each one.
//
// The invariant under test throughout is
//
//     total = available + booked + out + damaged + maintenance
//
// and it is checked from the database by `StockService.inconsistent()` after every scenario below,
// not inferred from the API's own answer. A service that computed all five numbers the same wrong
// way would agree with itself; the ledger and the holds would not.
import { todayIst } from '../src/bookings/booking.rules';
import { StockService } from '../src/inventory/stock.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;

describe('inventory stock management', () => {
  let t: TestApp;
  let stock: StockService;
  let cityId: number;
  let vendorToken: string;
  let vendorId: string;
  let categories: { id: string; key: string | null }[];
  const DAY = inDays(10);
  const NEXT = inDays(11);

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

  beforeEach(async () => {
    await t.reset();
    ({ token: vendorToken, id: vendorId } = await makeVendor('9811111111', 'Shree Tent House'));
    categories = (await as(vendorToken).get('/v1/partner/item-categories').expect(200)).body.items;
  });

  const addItem = (body: object = {}, token = vendorToken) =>
    as(token).post('/v1/partner/inventory', {
      name: 'Plastic chair', categoryId: cat('furniture'), unit: 'piece', rentPaise: 1_000, totalQty: 100,
      depositPaise: 500, damagePaise: 30_000, ...body,
    }, );

  const customer = async (phone: string, eventDate = DAY) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate, cityId, venueAddress: 'Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    return { token, eventId: event.id as string };
  };

  const serviceId = async () => (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [vendorId])).id as string;

  const rentalBody = async (eventId: string, lines: { itemId: string; qty: number }[], from = at(DAY, '10:00'), until = at(NEXT, '10:00')) => ({
    eventId, serviceId: await serviceId(), startsAt: from, endsAt: until, lines,
  });

  /** Request → vendor accepts → advance paid, so the hold is active rather than a timed hold. */
  const book = async (c: { token: string; eventId: string }, lines: { itemId: string; qty: number }[], from?: string, until?: string) => {
    const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, lines, from, until)).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    await as(c.token).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    return id;
  };

  /**
   * The item's five numbers. They are only ever true of one moment, so a booking ten days out is
   * read as of that day — on any other, those chairs really are sitting free in the yard.
   */
  const ON = at(DAY, '12:00');
  const item = async (id: string, on?: string) =>
    (await as(vendorToken).get(`/v1/partner/inventory/${id}${on ? `?on=${encodeURIComponent(on)}` : ''}`).expect(200)).body;
  const moveStock = (id: string, body: object) => as(vendorToken).post(`/v1/partner/inventory/${id}/stock`, body);
  const history = async (id: string, query = '') => (await as(vendorToken).get(`/v1/partner/inventory/${id}/movements${query}`).expect(200)).body;

  /**
   * The five numbers add up, read straight from the database. Called at the end of every test: the
   * point is not that one scenario is consistent but that none of them leaves stock that is not.
   */
  const consistent = async (it?: Record<string, number>, on = ON) => {
    expect(await stock.inconsistent(undefined, undefined, new Date(on))).toEqual([]);
    expect(await stock.inconsistent()).toEqual([]);
    if (it) expect(it.totalQty).toBe(it.availableNow + it.bookedQty + it.outQty + it.damagedQty + it.maintenanceQty);
  };

  // ---------- the five numbers ----------

  describe('the stock equation', () => {
    it('a new item is all available, and says so in every one of the five numbers', async () => {
      const chair = (await addItem().expect(201)).body;
      expect(chair).toMatchObject({ totalQty: 100, availableNow: 100, bookedQty: 0, outQty: 0, damagedQty: 0, maintenanceQty: 0 });
      // repairQty survives as the sum of the two buckets, because the booking engine counts with it.
      expect(chair.repairQty).toBe(0);
      await consistent(chair);
    });

    it('a booking moves stock from available to booked without changing the total', async () => {
      const chair = (await addItem().expect(201)).body;
      await book(await customer('9833333333'), [{ itemId: chair.id, qty: 30 }]);

      const onTheDay = await item(chair.id, ON);
      expect(onTheDay).toMatchObject({ totalQty: 100, availableNow: 70, bookedQty: 30, outQty: 0, damagedQty: 0, maintenanceQty: 0 });
      await consistent(onTheDay);

      // And today, when the chairs are still sitting in the yard, all hundred are free — the point
      // of quoting the numbers as of a moment rather than collapsing them into one figure.
      expect(await item(chair.id)).toMatchObject({ availableNow: 100, bookedQty: 0 });
    });

    it('dispatched stock is counted as out, not as booked — it is not in the yard any more', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      const id = await book(c, [{ itemId: chair.id, qty: 30 }], at(DAY, '10:00'), at(NEXT, '10:00'));
      const line = (await as(vendorToken).get(`/v1/partner/bookings/${id}/rental`).expect(200)).body.lines[0].id;
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/prepare`).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/load`, { lines: [{ lineId: line, qty: 30 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/dispatch`, { lines: [{ lineId: line, qty: 30 }] }).expect(200);

      const after = await item(chair.id, ON);
      expect(after).toMatchObject({ totalQty: 100, availableNow: 70, bookedQty: 0, outQty: 30 });
      await consistent(after);
    });

    it('damaged and maintenance stock leaves the bookable pool and the equation still holds', async () => {
      const chair = (await addItem().expect(201)).body;
      await moveStock(chair.id, { action: 'damage', qty: 8, note: 'Legs cracked' }).expect(200);
      await moveStock(chair.id, { action: 'maintenance', qty: 5, note: 'Washing' }).expect(200);
      const after = await item(chair.id);
      expect(after).toMatchObject({ totalQty: 100, availableNow: 87, damagedQty: 8, maintenanceQty: 5, repairQty: 13 });
      await consistent(after);

      // The customer's catalogue counts only what is bookable, and is told nothing about why.
      const pub = (await t.http().get(`/v1/vendors/${vendorId}/rentals`).expect(200)).body.items[0];
      expect(pub.stock).toBe(87);
      expect(pub.damagedQty).toBeUndefined();
      expect(pub.maintenanceQty).toBeUndefined();
      expect(pub.repairQty).toBeUndefined();
    });
  });

  // ---------- moving stock by hand ----------

  describe('stock actions', () => {
    it('add, remove and recount move the total and say what it was and what it became', async () => {
      const chair = (await addItem({ totalQty: 50 }).expect(201)).body;
      expect((await moveStock(chair.id, { action: 'add', qty: 20, note: 'Bought 20 more' }).expect(200)).body.totalQty).toBe(70);
      expect((await moveStock(chair.id, { action: 'remove', qty: 5, note: 'Sold' }).expect(200)).body.totalQty).toBe(65);
      expect((await moveStock(chair.id, { action: 'adjust', totalQty: 61, note: 'Counted the yard' }).expect(200)).body.totalQty).toBe(61);

      const { items } = await history(chair.id);
      expect(items.map((m: { kind: string; prevQty: number; newQty: number; qty: number }) => [m.kind, m.prevQty, m.qty, m.newQty])).toEqual([
        ['adjusted', 65, 4, 61],
        ['removed', 70, 5, 65],
        ['added', 50, 20, 70],
        ['initial', 0, 50, 50],
      ]);
      await consistent(await item(chair.id));
    });

    it('a recount has to say what it found, and a write-off why', async () => {
      const chair = (await addItem().expect(201)).body;
      expect((await moveStock(chair.id, { action: 'adjust', totalQty: 90 }).expect(400)).body.error.field).toBe('note');
      await moveStock(chair.id, { action: 'damage', qty: 2 }).expect(200); // a plain damage needs no reason
      expect((await moveStock(chair.id, { action: 'write_off', qty: 2 }).expect(400)).body.error.field).toBe('note');
    });

    it('damage → repair and maintenance → service are round trips, each on record', async () => {
      const chair = (await addItem().expect(201)).body;
      await moveStock(chair.id, { action: 'damage', qty: 10, note: 'Monsoon' }).expect(200);
      await moveStock(chair.id, { action: 'repair', qty: 6, note: 'Welded' }).expect(200);
      await moveStock(chair.id, { action: 'maintenance', qty: 4, note: 'Washing' }).expect(200);
      await moveStock(chair.id, { action: 'service', qty: 4, note: 'Back from the wash' }).expect(200);

      const after = await item(chair.id);
      expect(after).toMatchObject({ totalQty: 100, damagedQty: 4, maintenanceQty: 0, availableNow: 96 });
      const { items } = await history(chair.id);
      expect(items.map((m: { kind: string }) => m.kind)).toEqual(['serviced', 'maintenance', 'repaired', 'damaged', 'initial']);
      await consistent(after);
    });

    it('a write-off takes units out of damaged and out of the total in one movement, not two', async () => {
      const chair = (await addItem().expect(201)).body;
      await moveStock(chair.id, { action: 'damage', qty: 7, note: 'Broken' }).expect(200);
      const after = (await moveStock(chair.id, { action: 'write_off', qty: 7, note: 'Beyond repair, scrapped' }).expect(200)).body;
      expect(after).toMatchObject({ totalQty: 93, damagedQty: 7 - 7, availableNow: 93 });

      const { items } = await history(chair.id);
      const offs = items.filter((m: { kind: string }) => m.kind === 'written_off');
      expect(offs).toHaveLength(1);
      expect(offs[0]).toMatchObject({ bucket: 'total', prevQty: 100, qty: 7, newQty: 93, note: 'Beyond repair, scrapped' });
      await consistent(after);
    });

    it('refuses to move stock that is not there, naming how much is', async () => {
      const chair = (await addItem({ totalQty: 10 }).expect(201)).body;
      await moveStock(chair.id, { action: 'damage', qty: 4, note: 'Broken' }).expect(200);
      // Only 6 are in working order, so 7 cannot be washed.
      expect((await moveStock(chair.id, { action: 'maintenance', qty: 7 }).expect(409)).body.error).toMatchObject({ code: 'STOCK_SHORT', available: 6 });
      expect((await moveStock(chair.id, { action: 'repair', qty: 5 }).expect(409)).body.error).toMatchObject({ code: 'STOCK_SHORT', available: 4 });
      expect((await moveStock(chair.id, { action: 'service', qty: 1 }).expect(409)).body.error).toMatchObject({ code: 'STOCK_SHORT', available: 0 });
      expect((await moveStock(chair.id, { action: 'write_off', qty: 5, note: 'Scrap' }).expect(409)).body.error).toMatchObject({ code: 'STOCK_SHORT', available: 4 });
      // Removing working stock cannot quietly eat the damaged units.
      expect((await moveStock(chair.id, { action: 'remove', qty: 7, note: 'Sold' }).expect(409)).body.error).toMatchObject({ code: 'STOCK_SHORT', available: 6 });
      expect((await item(chair.id))).toMatchObject({ totalQty: 10, damagedQty: 4, maintenanceQty: 0 });
      await consistent(await item(chair.id));
    });

    it('negative and absurd quantities never reach the database', async () => {
      const chair = (await addItem().expect(201)).body;
      await moveStock(chair.id, { action: 'add', qty: 0 }).expect(400);
      await moveStock(chair.id, { action: 'add', qty: -5 }).expect(400);
      await moveStock(chair.id, { action: 'add', qty: 1.5 }).expect(400);
      await moveStock(chair.id, { action: 'adjust', totalQty: -1, note: 'x' }).expect(400);
      await moveStock(chair.id, { action: 'melt', qty: 1 }).expect(400);
      expect((await item(chair.id)).totalQty).toBe(100);
    });
  });

  // ---------- stock a booking has already committed ----------

  describe('stock cannot be taken away from bookings', () => {
    it('a removal, a recount and damage are all refused below what is committed', async () => {
      const chair = (await addItem().expect(201)).body;
      await book(await customer('9833333333'), [{ itemId: chair.id, qty: 60 }]);

      for (const body of [{ action: 'remove', qty: 50, note: 'Sold' }, { action: 'adjust', totalQty: 50, note: 'Counted' }, { action: 'damage', qty: 50 }]) {
        const err = (await moveStock(chair.id, body).expect(409)).body.error;
        expect(err).toMatchObject({ code: 'STOCK_COMMITTED', committed: 60 });
      }
      // Exactly down to the committed figure is allowed; one below is not.
      await moveStock(chair.id, { action: 'adjust', totalQty: 60, note: 'Counted' }).expect(200);
      await moveStock(chair.id, { action: 'remove', qty: 1, note: 'One more' }).expect(409);
      await consistent(await item(chair.id));
    });

    it('cancelling a booking gives the stock back', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      const id = await book(c, [{ itemId: chair.id, qty: 40 }]);
      expect((await item(chair.id, ON)).availableNow).toBe(60);

      await as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Changed the venue' }).expect(200);
      const after = await item(chair.id, ON);
      expect(after).toMatchObject({ availableNow: 100, bookedQty: 0, outQty: 0 });
      await consistent(after);

      // The history shows both sides of it: taken, then given back.
      const kinds = (await history(chair.id)).items.map((m: { kind: string; qty: number }) => `${m.kind}:${m.qty}`);
      expect(kinds).toEqual(expect.arrayContaining(['reserved:40', 'released:40']));
    });

    it('a hold that runs out gives the stock back without anyone doing anything', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      // A request the vendor has not answered holds stock on a timer.
      const id = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, [{ itemId: chair.id, qty: 25 }])).expect(201)).body.id;
      expect((await item(chair.id, ON)).availableNow).toBe(75);

      await t.db.query(`UPDATE capacity_holds SET expires_at = now() - interval '1 minute' WHERE booking_id = $1 AND status = 'hold'`, [id]);
      const after = await item(chair.id, ON);
      expect(after).toMatchObject({ availableNow: 100, bookedQty: 0 });
      await consistent(after);

      const kinds = (await history(chair.id)).items.map((m: { kind: string }) => m.kind);
      expect(kinds).toEqual(expect.arrayContaining(['reserved', 'hold_expired']));
    });

    it('two customers racing for the last of the stock: one wins, and nothing is counted twice', async () => {
      const chair = (await addItem({ totalQty: 30 }).expect(201)).body;
      const a = await customer('9833333333');
      const b = await customer('9844444444');
      const body = await rentalBody(a.eventId, [{ itemId: chair.id, qty: 20 }]);
      const other = await rentalBody(b.eventId, [{ itemId: chair.id, qty: 20 }]);

      const [one, two] = await Promise.all([
        as(a.token).post('/v1/engine-bookings', body),
        as(b.token).post('/v1/engine-bookings', other),
      ]);
      expect([one.status, two.status].sort()).toEqual([201, 409]);

      const after = await item(chair.id, ON);
      expect(after).toMatchObject({ totalQty: 30, bookedQty: 20, availableNow: 10 });
      await consistent(after);
    });

    it('a booking cannot be made for more than is available', async () => {
      const chair = (await addItem({ totalQty: 20 }).expect(201)).body;
      await moveStock(chair.id, { action: 'damage', qty: 5, note: 'Broken' }).expect(200);
      const c = await customer('9833333333');
      const err = (await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, [{ itemId: chair.id, qty: 16 }])).expect(409)).body.error;
      expect(err).toMatchObject({ code: 'NOT_AVAILABLE', available: 15, requested: 16 });
      await as(c.token).post('/v1/engine-bookings', await rentalBody(c.eventId, [{ itemId: chair.id, qty: 15 }])).expect(201);
      await consistent(await item(chair.id));
    });
  });

  // ---------- a return, and the damage it leaves behind ----------

  describe('returns', () => {
    it('damaged units come back into the damaged bucket and missing ones leave the total', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      const id = await book(c, [{ itemId: chair.id, qty: 20 }]);
      const line = (await as(vendorToken).get(`/v1/partner/bookings/${id}/rental`).expect(200)).body.lines[0].id;
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/prepare`).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/load`, { lines: [{ lineId: line, qty: 20 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/dispatch`, { lines: [{ lineId: line, qty: 20 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/deliver`, { lines: [{ lineId: line, qty: 20 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/return`, {
        lines: [{ lineId: line, returned: 15, damaged: 3, missing: 2, note: 'Two never came back' }],
      }).expect(200);

      // Nothing moves until the vendor has verified the count.
      expect(await item(chair.id, ON)).toMatchObject({ totalQty: 100, damagedQty: 0, outQty: 20 });
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/verify`).expect(200);

      const after = await item(chair.id, ON);
      expect(after).toMatchObject({ totalQty: 98, damagedQty: 3, maintenanceQty: 0, outQty: 0, bookedQty: 0, availableNow: 95 });
      await consistent(after);

      const moves = (await history(chair.id)).items;
      expect(moves.filter((m: { kind: string }) => m.kind === 'damaged')[0]).toMatchObject({ bucket: 'damaged', prevQty: 0, qty: 3, newQty: 3 });
      expect(moves.filter((m: { kind: string }) => m.kind === 'missing')[0]).toMatchObject({ bucket: 'total', prevQty: 100, qty: 2, newQty: 98 });
    });

    it('verifying twice does not deduct twice', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      const id = await book(c, [{ itemId: chair.id, qty: 10 }]);
      const line = (await as(vendorToken).get(`/v1/partner/bookings/${id}/rental`).expect(200)).body.lines[0].id;
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/prepare`).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/load`, { lines: [{ lineId: line, qty: 10 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/dispatch`, { lines: [{ lineId: line, qty: 10 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/deliver`, { lines: [{ lineId: line, qty: 10 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/return`, { lines: [{ lineId: line, returned: 8, damaged: 2, missing: 0 }] }).expect(200);
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/verify`).expect(200);
      const once = await item(chair.id, ON);

      // The second attempt is refused by the booking's own state, and changes no stock either way.
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/verify`).expect(409);
      expect(await item(chair.id, ON)).toMatchObject({ totalQty: once.totalQty, damagedQty: once.damagedQty });
      const damaged = (await history(chair.id)).items.filter((m: { kind: string }) => m.kind === 'damaged');
      expect(damaged).toHaveLength(1);
      await consistent(once);
    });
  });

  // ---------- who may touch it ----------

  describe('authorization', () => {
    it('another vendor cannot see, move or recount this vendor\'s stock', async () => {
      const chair = (await addItem().expect(201)).body;
      const other = await makeVendor('9855555555', 'Rival Tent House');

      await as(other.token).get(`/v1/partner/inventory/${chair.id}`).expect(404);
      await as(other.token).post(`/v1/partner/inventory/${chair.id}/stock`, { action: 'add', qty: 50 }).expect(404);
      await as(other.token).post(`/v1/partner/inventory/${chair.id}/stock`, { action: 'adjust', totalQty: 0, note: 'Gone' }).expect(404);
      await as(other.token).get(`/v1/partner/inventory/${chair.id}/movements`).expect(404);
      await as(other.token).get(`/v1/partner/inventory/${chair.id}/utilisation`).expect(404);
      // A 404 rather than a 403: a stranger learns nothing about whether the id exists.
      expect((await item(chair.id)).totalQty).toBe(100);
    });

    it('a customer token reaches none of it, and no token reaches any of it', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333');
      await as(c.token).post(`/v1/partner/inventory/${chair.id}/stock`, { action: 'add', qty: 1 }).expect(403);
      await as(c.token).get('/v1/partner/inventory/summary').expect(403);
      await t.http().get('/v1/partner/inventory/summary').expect(401);
      await t.http().post(`/v1/partner/inventory/${chair.id}/stock`).send({ action: 'add', qty: 1 }).expect(401);
    });

    it('the summary holds only this vendor\'s stock', async () => {
      await addItem({ totalQty: 100 }).expect(201);
      const other = await makeVendor('9855555555', 'Rival Tent House');
      const theirCats = (await as(other.token).get('/v1/partner/item-categories').expect(200)).body.items;
      await as(other.token).post('/v1/partner/inventory', {
        name: 'Their chair', categoryId: theirCats.find((x: { key: string }) => x.key === 'furniture').id, rentPaise: 1_000, totalQty: 7,
      }).expect(201);

      expect((await as(vendorToken).get('/v1/partner/inventory/summary').expect(200)).body.totals).toMatchObject({ items: 1, totalQty: 100 });
      expect((await as(other.token).get('/v1/partner/inventory/summary').expect(200)).body.totals).toMatchObject({ items: 1, totalQty: 7 });
    });
  });

  // ---------- the dashboard ----------

  describe('the vendor dashboard', () => {
    it('adds up every item and names the ones that need attention', async () => {
      const chair = (await addItem({ name: 'Plastic chair', totalQty: 100, minQty: 10 }).expect(201)).body;
      const deg = (await addItem({ name: 'Steel deg', categoryId: cat('cooking'), unit: 'deg', totalQty: 6, minQty: 1 }).expect(201)).body;
      await addItem({ name: 'Red carpet', categoryId: cat('tent_decor'), totalQty: 4, minQty: 1, condition: 'needs_repair' }).expect(201);

      await book(await customer('9833333333'), [{ itemId: chair.id, qty: 40 }]);
      await moveStock(chair.id, { action: 'damage', qty: 10, note: 'Cracked' }).expect(200);
      await moveStock(deg.id, { action: 'maintenance', qty: 6, note: 'All six being re-tinned' }).expect(200);

      const s = (await as(vendorToken).get(`/v1/partner/inventory/summary?on=${encodeURIComponent(ON)}`).expect(200)).body;
      expect(s.totals).toMatchObject({
        items: 3,
        totalQty: 110,          // 100 + 6 + 4
        bookedQty: 40,
        outQty: 0,
        damagedQty: 10,
        maintenanceQty: 6,
        availableQty: 54,       // 50 chairs + 0 degs + 4 carpets
        usableQty: 94,
      });
      expect(s.totals.totalQty).toBe(s.totals.availableQty + s.totals.bookedQty + s.totals.outQty + s.totals.damagedQty + s.totals.maintenanceQty);
      expect(s.totals.utilisationPercent).toBe(36); // 40 of 110

      // The deg has nothing free and sells in ones, so it is low; the chair has 50 and is not.
      expect(s.lowStock.map((x: { name: string }) => x.name)).toEqual(['Steel deg']);
      expect(s.attention.map((x: { name: string }) => x.name).sort()).toEqual(['Plastic chair', 'Red carpet', 'Steel deg']);
      expect(s.oversold).toEqual([]);
      expect(s.recent[0]).toMatchObject({ kind: 'maintenance', itemName: 'Steel deg', qty: 6 });
      await consistent();
    });

    it('today\'s dashboard still says what is promised for later', async () => {
      const chair = (await addItem().expect(201)).body;
      await book(await customer('9833333333'), [{ itemId: chair.id, qty: 40 }]);

      // As of now the yard is full: the booking is ten days away and the chairs are all here.
      const s = (await as(vendorToken).get('/v1/partner/inventory/summary').expect(200)).body;
      expect(s.totals).toMatchObject({ availableQty: 100, bookedQty: 0, peakAheadQty: 40, peakAheadPercent: 40 });
      // But the promise book is not empty, and the screen must be able to say so.
      expect(s.committedAhead).toEqual([expect.objectContaining({ name: 'Plastic chair', peakCommitted: 40, spareAtPeak: 60 })]);
    });

    it('utilisation reports the busiest moment ahead, not just today', async () => {
      const chair = (await addItem().expect(201)).body;
      const c = await customer('9833333333', inDays(40));
      await book(c, [{ itemId: chair.id, qty: 70 }], at(inDays(40), '10:00'), at(inDays(41), '10:00'));

      const u = (await as(vendorToken).get(`/v1/partner/inventory/${chair.id}/utilisation`).expect(200)).body;
      expect(u).toMatchObject({ usableQty: 100, peakCommitted: 70, spareAtPeak: 30, peakPercent: 70, upcomingBookings: 1, upcomingUnits: 70 });
      // Nothing is committed today, so the item itself still shows everything free.
      expect((await item(chair.id)).availableNow).toBe(100);
    });

    it('an empty yard answers with zeroes rather than failing', async () => {
      const s = (await as(vendorToken).get('/v1/partner/inventory/summary').expect(200)).body;
      expect(s.totals).toMatchObject({ items: 0, totalQty: 0, utilisationPercent: 0 });
      expect(s.lowStock).toEqual([]);
      expect(s.recent).toEqual([]);
    });
  });

  // ---------- the history ----------

  describe('stock history', () => {
    it('pages backwards without repeating or skipping a movement', async () => {
      const chair = (await addItem({ totalQty: 1 }).expect(201)).body;
      for (let i = 0; i < 12; i++) await moveStock(chair.id, { action: 'add', qty: 1, note: `Batch ${i}` }).expect(200);

      const first = await history(chair.id, '?limit=5');
      expect(first.items).toHaveLength(5);
      expect(first.hasMore).toBe(true);

      const seen: string[] = first.items.map((m: { id: string }) => m.id);
      let cursor = first.nextCursor;
      while (cursor) {
        const page = await history(chair.id, `?limit=5&cursor=${encodeURIComponent(cursor)}`);
        seen.push(...page.items.map((m: { id: string }) => m.id));
        cursor = page.nextCursor;
      }
      // 12 additions + the opening count, each exactly once.
      expect(seen).toHaveLength(13);
      expect(new Set(seen).size).toBe(13);
      expect((await item(chair.id)).totalQty).toBe(13);
    });

    it('a made-up page marker is refused rather than silently answering the first page', async () => {
      const chair = (await addItem().expect(201)).body;
      expect((await as(vendorToken).get(`/v1/partner/inventory/${chair.id}/movements?cursor=nonsense`).expect(400)).body.error.field).toBe('cursor');
      await as(vendorToken).get(`/v1/partner/inventory/${chair.id}/movements?limit=0`).expect(400);
      await as(vendorToken).get(`/v1/partner/inventory/${chair.id}/movements?limit=500`).expect(400);
    });

    it('history is never rewritten: an edit adds a row, it does not change the last one', async () => {
      const chair = (await addItem({ totalQty: 10 }).expect(201)).body;
      await moveStock(chair.id, { action: 'add', qty: 5, note: 'First' }).expect(200);
      const before = (await history(chair.id)).items;
      await as(vendorToken).patch(`/v1/partner/inventory/${chair.id}`, { totalQty: 20 }).expect(200);
      const after = (await history(chair.id)).items;

      expect(after).toHaveLength(before.length + 1);
      // Everything that was already written is there, unchanged, under the same ids.
      expect(after.slice(1)).toEqual(before);
      expect(after[0]).toMatchObject({ kind: 'added', bucket: 'total', prevQty: 15, qty: 5, newQty: 20, note: 'Stock edited' });
    });

    it('a vendor\'s own date block shows in the history as its own kind, not as a booking', async () => {
      const chair = (await addItem().expect(201)).body;
      const block = (await as(vendorToken).post(`/v1/partner/inventory/${chair.id}/blocks`, {
        from: at(DAY, '00:00'), until: at(NEXT, '23:00'), qty: 30, note: 'Own family function',
      }).expect(201)).body;
      expect((await history(chair.id)).items[0]).toMatchObject({ kind: 'blocked', qty: 30, note: 'Own family function', bookingId: null });

      await as(vendorToken).del(`/v1/partner/inventory/${chair.id}/blocks/${block.id}`).expect(204);
      expect((await history(chair.id)).items[0]).toMatchObject({ kind: 'released', qty: 30 });
      await consistent(await item(chair.id));
    });
  });
});
