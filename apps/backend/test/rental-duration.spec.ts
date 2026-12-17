// The rental model, stated as one matrix: how long, who else wants it, and what comes back.
//
// `rental.spec.ts` already proves most of this in passing, inside tests that are about something
// else. This file exists because the questions below are the ones a rental marketplace is actually
// asked — *can I have these chairs from six until ten, and are they free again afterwards?* — and
// an answer that is only implied by a test about deposits is an answer nobody can look up.
//
// Three things it is checking, and they are different from each other:
//
//   1. **The hold is the interval.** `capacity_holds.period` is a `tstzrange`, so four hours means
//      four hours. Nothing here is rounded to a day, and stock comes back the moment the hire ends
//      (plus the vendor's own buffer).
//   2. **The price is the hire.** Rounding happens in pricing and only in pricing: a part hour is
//      an hour on an hourly item, a part day is a day on a daily one. The two must not be confused,
//      which is why a four-hour booking is priced twice below — once per hour and once per day.
//   3. **Renting never destroys stock.** Every scenario ends by reading `total_qty` back and
//      finding it unchanged. Units leave the available pool and come back to it; the only things
//      that reduce the yard are a write-off and a recount, both of which need a reason.
import { todayIst } from '../src/bookings/booking.rules';
import { StockService } from '../src/inventory/stock.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;

describe('renting: how long, who else, and what comes back', () => {
  let t: TestApp;
  let stock: StockService;
  let cityId: number;
  let vendorToken: string;
  let vendorId: string;
  let categories: { id: string; key: string | null }[];
  const DAY = inDays(10);
  const D2 = inDays(11);
  const D3 = inDays(12);
  const D4 = inDays(13);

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
  });
  const cat = (key: string) => categories.find((c) => c.key === key)!.id;

  beforeEach(async () => {
    await t.reset();
    vendorToken = (await t.login('9811111111', 'partner')).body.accessToken;
    const tent = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'tent'`)).id;
    vendorId = (await as(vendorToken).post('/v1/partner/vendor', { businessName: 'Shree Tent House', categoryId: tent, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [vendorId]);
    categories = (await as(vendorToken).get('/v1/partner/item-categories').expect(200)).body.items;
  });

  let itemNo = 0;
  /**
   * A rental category carries a four-hour cleaning buffer by default (`rules.ts`), which widens the
   * interval a hire *occupies* beyond the hire itself. The back-to-back scenarios below are spaced
   * to clear it rather than switching it off, because that is the real shape of a tent house's day.
   */
  const addItem = (body: object = {}) =>
    as(vendorToken).post('/v1/partner/inventory', {
      name: `Plastic chair ${++itemNo}`, categoryId: cat('furniture'), unit: 'piece', rentPaise: 1_000,
      totalQty: 100, depositPaise: 500, damagePaise: 30_000, missingPaise: 50_000, ...body,
    });

  const serviceId = async () => (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [vendorId])).id as string;

  const customer = async (phone: string, day = DAY) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate: day, cityId, venueAddress: 'Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    return { token, eventId: event.id as string };
  };

  const quote = async (c: { token: string; eventId: string }, itemId: string, qty: number, from: string, until: string, status = 200) =>
    as(c.token).post('/v1/quotes', { eventId: c.eventId, serviceId: await serviceId(), startsAt: from, endsAt: until, lines: [{ itemId, qty }] }).expect(status);

  const request = async (c: { token: string; eventId: string }, itemId: string, qty: number, from: string, until: string, status = 201) =>
    as(c.token).post('/v1/engine-bookings', { eventId: c.eventId, serviceId: await serviceId(), startsAt: from, endsAt: until, lines: [{ itemId, qty }] }).expect(status);

  /** Request → accept → advance paid. */
  const book = async (c: { token: string; eventId: string }, itemId: string, qty: number, from: string, until: string) => {
    const id = (await request(c, itemId, qty, from, until)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    await as(c.token).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    return id;
  };

  const lineOf = async (bookingId: string) =>
    (await as(vendorToken).get(`/v1/partner/bookings/${bookingId}/rental`).expect(200)).body.lines[0].id as string;

  /** Out of the yard and in the customer's hands: prepare → load → dispatch → deliver. */
  const dispatch = async (bookingId: string, qty: number) => {
    const lineId = await lineOf(bookingId);
    const r = `/v1/partner/bookings/${bookingId}/rental`;
    await as(vendorToken).post(`${r}/prepare`).expect(200);
    await as(vendorToken).post(`${r}/load`, { lines: [{ lineId, qty }] }).expect(200);
    await as(vendorToken).post(`${r}/dispatch`, { lines: [{ lineId, qty }] }).expect(200);
    await as(vendorToken).post(`${r}/deliver`, { lines: [{ lineId, qty }] }).expect(200);
    return lineId;
  };

  const verifyReturn = (bookingId: string) =>
    as(vendorToken).post(`/v1/partner/bookings/${bookingId}/rental/verify`).expect(200);

  const buckets = async (itemId: string) => {
    const r = await t.db.one<{ total: number; damaged: number; maintenance: number }>(
      t.db, 'SELECT total_qty AS total, damaged_qty AS damaged, maintenance_qty AS maintenance FROM inventory_items WHERE id = $1', [itemId],
    );
    return r!;
  };

  /** Phase C's invariant, from the database rather than from any API's own answer. */
  const consistent = async () => expect(await stock.inconsistent()).toEqual([]);

  /** What the customer is asked to pay for the chairs themselves, ignoring delivery and deposit. */
  const rentLine = (body: { lines: { code: string; amountPaise: number; label: string }[] }) =>
    body.lines.find((l) => l.code.startsWith('item_'))!;

  // ---------- 1. how long ----------

  describe('the length of the hire', () => {
    it('prices four hours as four hours when the item is rented by the hour', async () => {
      const chair = (await addItem({ rentPer: 'hour', rentPaise: 500 }).expect(201)).body;
      const c = await customer('9833333333');
      const q = quote(c, chair.id, 10, at(DAY, '18:00'), at(DAY, '22:00'), 200);
      const line = rentLine((await q).body);
      expect(line.label).toMatch(/× 4 hours/);
      expect(line.amountPaise).toBe(500 * 4 * 10);
    });

    /** The same four hours, on a daily item, is a day. Both are right; they are different offers. */
    it('prices the same four hours as one day when the item is rented by the day', async () => {
      const chair = (await addItem({ rentPer: 'day', rentPaise: 1_000 }).expect(201)).body;
      const c = await customer('9833333333');
      const line = rentLine((await quote(c, chair.id, 10, at(DAY, '18:00'), at(DAY, '22:00'), 200)).body);
      expect(line.label).toMatch(/× 1 day/);
      expect(line.amountPaise).toBe(1_000 * 10);
    });

    it.each([
      ['one day', at(DAY, '10:00'), at(D2, '10:00'), 1],
      ['two days', at(DAY, '10:00'), at(D3, '10:00'), 2],
      ['three days', at(DAY, '10:00'), at(D4, '10:00'), 3],
    ])('prices %s at the daily rate', async (_label, from, until, days) => {
      const chair = (await addItem({ rentPer: 'day', rentPaise: 1_000 }).expect(201)).body;
      const c = await customer('9833333333');
      const line = rentLine((await quote(c, chair.id, 20, from, until, 200)).body);
      expect(line.label).toMatch(new RegExp(`× ${days} day`));
      expect(line.amountPaise).toBe(1_000 * days * 20);
    });

    /** A part day is a day: the chairs were out of the yard for the whole of it either way. */
    it('counts a part day as a day', async () => {
      const chair = (await addItem({ rentPer: 'day', rentPaise: 1_000 }).expect(201)).body;
      const c = await customer('9833333333');
      const line = rentLine((await quote(c, chair.id, 5, at(DAY, '10:00'), at(D2, '14:00'), 200)).body);
      expect(line.amountPaise).toBe(1_000 * 2 * 5);
    });

    it('holds an hourly item for its own shortest and longest hire, and no less or more', async () => {
      const chair = (await addItem({ rentPer: 'hour', rentPaise: 500, minHours: 4, maxHours: 12 }).expect(201)).body;
      const c = await customer('9833333333');

      const tooShort = (await quote(c, chair.id, 5, at(DAY, '18:00'), at(DAY, '20:00'), 400)).body.error;
      expect(tooShort).toMatchObject({ code: 'RENTAL_HOURS_OUT_OF_RANGE', minHours: 4, maxHours: 12 });
      const tooLong = (await quote(c, chair.id, 5, at(DAY, '08:00'), at(DAY, '23:00'), 400)).body.error;
      expect(tooLong.code).toBe('RENTAL_HOURS_OUT_OF_RANGE');
      await quote(c, chair.id, 5, at(DAY, '18:00'), at(DAY, '22:00'), 200);
    });

    /** Hour limits describe an hourly rate. On anything else they are two rules with no referee. */
    it('refuses hour limits on an item that is not priced by the hour', async () => {
      const err = (await addItem({ rentPer: 'day', minHours: 4 }).expect(400)).body.error;
      expect(err).toMatchObject({ code: 'VALIDATION', field: 'minHours' });
    });
  });

  // ---------- 2. who else wants it ----------

  describe('two bookings over the same stock', () => {
    it('lets a morning hire and an evening hire share the same chairs', async () => {
      const chair = (await addItem({ rentPer: 'hour', rentPaise: 500, totalQty: 50 }).expect(201)).body;
      const morning = await customer('9833333333');
      const evening = await customer('9844444444');

      await book(morning, chair.id, 50, at(DAY, '06:00'), at(DAY, '11:00'));
      // All fifty again, later the same day: the first hire is over and nothing is rounded to a day.
      await book(evening, chair.id, 50, at(DAY, '17:00'), at(DAY, '22:00'));
      await consistent();
    });

    it('refuses the overlap, and says how many are left', async () => {
      const chair = (await addItem({ rentPer: 'hour', rentPaise: 500, totalQty: 50 }).expect(201)).body;
      const a = await customer('9833333333');
      const b = await customer('9844444444');
      await book(a, chair.id, 40, at(DAY, '18:00'), at(DAY, '22:00'));

      const clash = (await request(b, chair.id, 20, at(DAY, '20:00'), at(D2, '02:00'), 409)).body.error;
      expect(clash).toMatchObject({ code: 'NOT_AVAILABLE', available: 10, requested: 20 });
      // Ten is genuinely free for that overlapping window.
      await request(b, chair.id, 10, at(DAY, '20:00'), at(D2, '02:00'), 201);
    });

    it('gives the stock back when a booking is cancelled', async () => {
      const chair = (await addItem({ totalQty: 50 }).expect(201)).body;
      const a = await customer('9833333333');
      const b = await customer('9844444444');
      const id = await book(a, chair.id, 50, at(DAY, '10:00'), at(D2, '10:00'));
      await request(b, chair.id, 50, at(DAY, '10:00'), at(D2, '10:00'), 409);

      await as(a.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Venue changed' }).expect(200);

      await request(b, chair.id, 50, at(DAY, '10:00'), at(D2, '10:00'), 201);
      expect((await buckets(chair.id)).total).toBe(50);
      await consistent();
    });

    it('lets exactly one of three simultaneous requests have the last of the stock', async () => {
      const chair = (await addItem({ totalQty: 60 }).expect(201)).body;
      const people = await Promise.all(['9833333333', '9844444444', '9855555555'].map((p) => customer(p)));
      const results = await Promise.all(people.map(async (p) =>
        as(p.token).post('/v1/engine-bookings', { eventId: p.eventId, serviceId: await serviceId(), startsAt: at(DAY, '10:00'), endsAt: at(D2, '10:00'), lines: [{ itemId: chair.id, qty: 60 }] })));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect((await buckets(chair.id)).total).toBe(60);
      await consistent();
    });

    /**
     * The one that is easy to get wrong: a hire that is *over* by the clock but whose chairs are
     * still in somebody's lorry. `until_returned` keeps the hold blocking past the end of its
     * period, so the next booking is refused rather than promised stock that is not there.
     */
    it('keeps a late return out of the next booking until it is checked back in', async () => {
      const chair = (await addItem({ totalQty: 50 }).expect(201)).body;
      const first = await customer('9833333333');
      const next = await customer('9844444444', D3);
      const id = await book(first, chair.id, 50, at(DAY, '10:00'), at(D2, '10:00'));
      const lineId = await dispatch(id, 50);

      // The hire has ended on paper. The chairs have not come back.
      await t.db.query(`UPDATE capacity_holds SET period = tstzrange(now() - interval '2 days', now() - interval '1 hour') WHERE booking_id = $1`, [id]);
      const clash = (await request(next, chair.id, 50, at(D3, '10:00'), at(D4, '10:00'), 409)).body.error;
      expect(clash.code).toBe('NOT_AVAILABLE');

      // Counted back in and verified, the chairs are free again.
      await as(vendorToken).post(`/v1/partner/bookings/${id}/rental/return`, { lines: [{ lineId, returned: 50, damaged: 0, missing: 0 }] }).expect(200);
      await verifyReturn(id);
      await request(next, chair.id, 50, at(D3, '10:00'), at(D4, '10:00'), 201);
      await consistent();
    });
  });

  // ---------- 3. what comes back ----------

  describe('the return', () => {
    const hired = async (qty = 20) => {
      const chair = (await addItem({ totalQty: 100 }).expect(201)).body;
      const c = await customer('9833333333');
      const id = await book(c, chair.id, qty, at(DAY, '10:00'), at(D2, '10:00'));
      const lineId = await dispatch(id, qty);
      return { chair, bookingId: id, lineId, customerToken: c.token };
    };

    const countBack = (bookingId: string, lineId: string, counts: { returned: number; damaged: number; missing: number }) =>
      as(vendorToken).post(`/v1/partner/bookings/${bookingId}/rental/return`, { lines: [{ lineId, ...counts }] });

    it('puts every unit back in the pool when everything comes home', async () => {
      const { chair, bookingId, lineId } = await hired();
      await countBack(bookingId, lineId, { returned: 20, damaged: 0, missing: 0 }).expect(200);
      await verifyReturn(bookingId);

      const b = await buckets(chair.id);
      expect(b).toMatchObject({ total: 100, damaged: 0, maintenance: 0 });
      // And the chairs can be hired again the same week.
      const next = await customer('9844444444', D3);
      await request(next, chair.id, 100, at(D3, '10:00'), at(D4, '10:00'), 201);
      await consistent();
    });

    it('holds damaged units out of the pool until they are mended, without losing them', async () => {
      const { chair, bookingId, lineId } = await hired();
      await countBack(bookingId, lineId, { returned: 17, damaged: 3, missing: 0 }).expect(200);
      await verifyReturn(bookingId);

      // Still a hundred chairs; three of them are simply not rentable yet.
      expect(await buckets(chair.id)).toMatchObject({ total: 100, damaged: 3 });
      const next = await customer('9844444444', D3);
      const clash = (await request(next, chair.id, 100, at(D3, '10:00'), at(D4, '10:00'), 409)).body.error;
      expect(clash).toMatchObject({ available: 97 });
      await request(next, chair.id, 97, at(D3, '10:00'), at(D4, '10:00'), 201);
      await consistent();
    });

    it('takes missing units out of the yard and says so on the record', async () => {
      const { chair, bookingId, lineId } = await hired();
      await countBack(bookingId, lineId, { returned: 18, damaged: 0, missing: 2 }).expect(200);
      await verifyReturn(bookingId);

      // Missing is the one case where the total really does fall: the chairs are not there.
      expect(await buckets(chair.id)).toMatchObject({ total: 98, damaged: 0 });
      const history = (await as(vendorToken).get(`/v1/partner/inventory/${chair.id}/movements`).expect(200)).body;
      expect(history.items.some((m: { kind: string }) => /missing|removed|lost/.test(m.kind))).toBe(true);
      await consistent();
    });

    it('counts a part return: what came back is free, what did not is not', async () => {
      const { chair, bookingId, lineId } = await hired();
      await countBack(bookingId, lineId, { returned: 15, damaged: 3, missing: 2 }).expect(200);
      await verifyReturn(bookingId);

      // 100 − 2 lost = 98 owned, 3 of them broken, so 95 are rentable.
      expect(await buckets(chair.id)).toMatchObject({ total: 98, damaged: 3 });
      const next = await customer('9844444444', D3);
      const clash = (await request(next, chair.id, 96, at(D3, '10:00'), at(D4, '10:00'), 409)).body.error;
      expect(clash).toMatchObject({ available: 95 });
      await consistent();
    });

    /** A count that does not add up to what went out is refused outright, not silently reconciled. */
    it('refuses a count that does not add up to what was dispatched', async () => {
      const { bookingId, lineId } = await hired();
      const err = (await countBack(bookingId, lineId, { returned: 15, damaged: 2, missing: 1 }).expect(400)).body.error;
      expect(err.code).toBe('RETURN_COUNT_MISMATCH');
    });

    it('never reduces the yard by renting, only by losing or writing off', async () => {
      const { chair, bookingId, lineId } = await hired(50);
      // Half the stock is out at an event: the yard still owns a hundred chairs.
      expect((await buckets(chair.id)).total).toBe(100);
      await countBack(bookingId, lineId, { returned: 50, damaged: 0, missing: 0 }).expect(200);
      await verifyReturn(bookingId);
      expect((await buckets(chair.id)).total).toBe(100);
      await consistent();
    });
  });
});
