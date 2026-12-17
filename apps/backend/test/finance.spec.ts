// Phase F — the vendor's financial dashboard.
//
// This phase is arithmetic, so the tests are mostly arithmetic too, and they are written against
// three things that are easy to get wrong and expensive to get wrong quietly:
//
//  1. **What is not income.** GST the vendor collects for the government, a security deposit they
//     are holding, and a coupon EventSeva paid for are all money that moves through a vendor's
//     hands without ever being theirs. Each one, counted as revenue, would inflate profit by its
//     own size and nothing would look broken.
//  2. **Which day a number lands on.** Booking money is dated by the event; spending by the day it
//     was spent. A test that only ever uses today cannot tell a working window from a missing one,
//     so every range here is deliberately offset.
//  3. **Whose money it is.** Every figure is scoped to one vendor, and a second vendor with money
//     of their own is present in the authorization tests to prove the scoping is real rather than
//     merely untested.
import { todayIst } from '../src/bookings/booking.rules';
import { BookingsService } from '../src/bookings/bookings.service';
import { FakeGateway, PAYMENT_GATEWAY } from '../src/payments/gateway';
import { CloudinaryService, signParams } from '../src/media/cloudinary.service';
import { dueDay, monthsToCheck } from '../src/finance/recurring.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;

/** ₹15,000 a booking, 25% advance — the numbers every total below is built out of. */
const PRICE = 1_500_000;

describe('vendor finance (Phase F)', () => {
  let t: TestApp;
  let gateway: FakeGateway;
  let cityId: number;
  let token: string;
  let vendorId: string;
  let serviceId: string;
  let customerToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    gateway = t.app.get(PAYMENT_GATEWAY);
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());

  const as = (tok: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${tok}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${tok}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${tok}`).send(body),
    delete: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${tok}`),
  });

  const makeVendor = async (phone: string, name: string, slug = 'dj') => {
    const tok = (await t.login(phone, 'partner')).body.accessToken;
    const cat = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(tok).post('/v1/partner/vendor', { businessName: name, categoryId: cat, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [id]);
    return { token: tok, id };
  };

  beforeEach(async () => {
    await t.reset();
    await t.db.query('TRUNCATE featured_purchases CASCADE');
    ({ token, id: vendorId } = await makeVendor('9811111111', 'Raj DJ'));
    serviceId = (await as(token).post('/v1/partner/services', { title: 'Wedding DJ', pricePaise: PRICE, unit: 'per_event' }).expect(201)).body.id;
    customerToken = (await t.login('9822222222')).body.accessToken;
  });

  /**
   * One booking, confirmed and dated to `day`.
   *
   * The day is moved with SQL on purpose and it is the only statement in this file that writes to a
   * booking. The booking engine will not take a job in the past — `TOO_LATE_TO_BOOK` — so there is
   * no way over HTTP to produce the thing a P&L exists to report on, which is work that has already
   * happened. Everything else here goes through the API.
   */
  // A vendor can only be booked once per slot, so each booking gets an event day of its own.
  let eventNo = 0;
  const booking = async (day: string, opts: { pay?: boolean; cash?: boolean; cust?: string } = {}) => {
    const cust = opts.cust ?? customerToken;
    const event = (await as(cust).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: inDays(20 + ++eventNo), cityId }).expect(201)).body;
    const id = (await as(cust).post('/v1/bookings', {
      eventId: event.id, vendorId, serviceId, slot: 'night', ...(opts.cash ? { payMode: 'cash' } : {}),
    }).expect(201)).body.id as string;
    await as(token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    if (opts.pay !== false && !opts.cash) await as(cust).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    await t.db.query('UPDATE bookings SET day = $2 WHERE id = $1', [id, day]);
    return id;
  };

  const row = async (id: string) =>
    (await t.db.one<{ amount_paise: number; tax_paise: number; commission_paise: number; advance_paise: number }>(
      t.db,
      'SELECT amount_paise, tax_paise, commission_paise, advance_paise FROM bookings WHERE id = $1',
      [id],
    ))!;

  const summary = async (query = '', tok = token) => (await as(tok).get(`/v1/partner/finance/summary${query}`).expect(200)).body;
  const receivables = async (tok = token) => (await as(tok).get('/v1/partner/finance/receivables').expect(200)).body;
  const addExpense = (body: object, tok = token) => as(tok).post('/v1/partner/finance/expenses', body);
  const SPEND = { category: 'fuel', amountPaise: 500_000, spentOn: todayIst() };

  const profitOf = async (bookingId: string, tok = token) =>
    (await as(tok).get(`/v1/partner/finance/bookings/${bookingId}/profit`).expect(200)).body;

  /**
   * `vendor_expenses.booking_id` has been written and indexed since Phase F and nothing ever read
   * it back: a vendor could tag the lorry diesel to the Sharma wedding and then had no way to ask
   * what the Sharma wedding came to.
   */
  describe('what one booking came to', () => {
    it('is the price less tax and commission, before anybody has tagged a cost to it', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      const p = await profitOf(id);

      expect(p).toMatchObject({ bookingId: id, counted: true, status: 'confirmed' });
      expect(p.revenue.netPaise).toBe(b.amount_paise - b.tax_paise);
      expect(p.costs.commissionPaise).toBe(b.commission_paise);
      expect(p.costs.expensesPaise).toBe(0);
      expect(p.profitPaise).toBe(b.amount_paise - b.tax_paise - b.commission_paise);
    });

    it('takes off the costs the vendor tagged to it, and nothing they tagged elsewhere', async () => {
      const mine = await booking(inDays(-3));
      const other = await booking(inDays(-4));
      const before = (await profitOf(mine)).profitPaise;

      await addExpense({ ...SPEND, bookingId: mine, amountPaise: 120_000 }).expect(201);
      // Tagged to the other job, and to no job at all: neither may touch this booking's margin.
      await addExpense({ ...SPEND, bookingId: other, amountPaise: 300_000 }).expect(201);
      await addExpense({ ...SPEND, amountPaise: 900_000 }).expect(201);

      const p = await profitOf(mine);
      expect(p.costs).toMatchObject({ expensesPaise: 120_000, expenses: 1 });
      expect(p.profitPaise).toBe(before - 120_000);
      // Godown rent is nobody's booking in particular, and is not divided by any rule this code picks.
      expect(p.excludes).toContain('overheads not tagged to this booking');
    });

    it('counts an extra charge the customer agreed to, and not one they were only asked for', async () => {
      const id = await booking(inDays(-3));
      const before = (await profitOf(id)).profitPaise;
      const charge = (await t.db.one<{ id: string }>(
        t.db,
        `INSERT INTO booking_charges (booking_id, kind, description, qty, amount_paise, created_by)
         VALUES ($1, 'other', 'Extra hour', 1, 50000, (SELECT customer_id FROM bookings WHERE id = $1)) RETURNING id`,
        [id],
      ))!;
      expect((await profitOf(id)).profitPaise).toBe(before);

      await t.db.query(`UPDATE booking_charges SET status = 'accepted' WHERE id = $1`, [charge.id]);
      const p = await profitOf(id);
      expect(p.revenue).toMatchObject({ extraChargesPaise: 50_000, extraCharges: 1 });
      expect(p.profitPaise).toBe(before + 50_000);
    });

    /** A job that never happened has no margin, rather than a profit on something cancelled. */
    it('is zero on a booking that never became money', async () => {
      const id = await booking(inDays(-3));
      await t.db.query(`UPDATE bookings SET status = 'cancelled_by_customer' WHERE id = $1`, [id]);
      const p = await profitOf(id);
      expect(p).toMatchObject({ counted: false, profitPaise: 0 });
      expect(p.revenue.netPaise).toBe(0);
      expect(p.costs.commissionPaise).toBe(0);
    });

    it('is not another vendor’s to read', async () => {
      const id = await booking(inDays(-3));
      const rival = await makeVendor('9855555555', 'Rival DJ');
      await as(rival.token).get(`/v1/partner/finance/bookings/${id}/profit`).expect(404);
      await t.http().get(`/v1/partner/finance/bookings/${id}/profit`).expect(401);
    });
  });

  // ------------------------------------------------------------------ income

  describe('what counts as income', () => {
    it('a confirmed booking on a past day is revenue, and the commission on it is a cost', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);

      const s = await summary();
      expect(s.basis).toBe('event_day');
      expect(s.income).toMatchObject({
        bookings: 1,
        serviceRevenuePaise: b.amount_paise - b.tax_paise,
        extraChargesPaise: 0,
        refundsPaise: 0,
        netRevenuePaise: b.amount_paise - b.tax_paise,
      });
      expect(s.expenses.commissionPaise).toBe(b.commission_paise);
      expect(s.profit.netProfitPaise).toBe(s.income.netRevenuePaise - s.expenses.totalPaise);
      // Nothing was spent beyond the commission, so profit is the price less EventSeva's cut.
      expect(s.profit.netProfitPaise).toBe(b.amount_paise - b.tax_paise - b.commission_paise);
    });

    /**
     * GST is collected for the government. The slot pricing path does not charge any, so the tax is
     * put on the row directly — the rule being tested is "a booking carrying tax contributes its
     * price *without* the tax", and that rule has to hold whichever pricing path produced the row.
     */
    it('leaves out the GST, and shows it as money being held instead', async () => {
      const id = await booking(inDays(-3));
      await t.db.query('UPDATE bookings SET tax_paise = 180_000 WHERE id = $1', [id]);

      const s = await summary();
      expect(s.income.serviceRevenuePaise).toBe(PRICE - 180_000);
      expect(s.held.taxCollectedPaise).toBe(180_000);
      // And the profit moved by exactly the tax, not by some share of it.
      expect(s.profit.netProfitPaise).toBe(PRICE - 180_000 - (await row(id)).commission_paise);
    });

    it('a security deposit is the customer’s money, not income', async () => {
      const id = await booking(inDays(-3));
      await t.db.query('UPDATE bookings SET deposit_paise = 250_000 WHERE id = $1', [id]);

      const s = await summary();
      expect(s.held.depositsPaise).toBe(250_000);
      expect(s.income.netRevenuePaise).toBe(PRICE);
      expect(s.income.serviceRevenuePaise).toBe(PRICE);
    });

    it('a refund comes off the revenue it was refunded from', async () => {
      const id = await booking(inDays(-3));
      await t.db.query('UPDATE bookings SET refund_paise = 300_000 WHERE id = $1', [id]);

      const s = await summary();
      expect(s.income).toMatchObject({ serviceRevenuePaise: PRICE, refundsPaise: 300_000, netRevenuePaise: PRICE - 300_000 });
    });

    it('a booking nobody has confirmed is not income, and neither is a cancelled one', async () => {
      await booking(inDays(-3), { pay: false });
      expect((await summary()).income).toMatchObject({ bookings: 0, netRevenuePaise: 0 });

      const paid = await booking(inDays(-4));
      await t.db.query(`UPDATE bookings SET status = 'cancelled_by_customer' WHERE id = $1`, [paid]);
      expect((await summary()).income.bookings).toBe(0);
    });

    /**
     * Work that has not happened is not income — and cannot be, because the range refuses to end in
     * the future. The money is not lost, it is a receivable; see the receivables tests below.
     */
    it('a booking for a future event is not income yet', async () => {
      await booking(inDays(20));
      expect((await summary()).income).toMatchObject({ bookings: 0, netRevenuePaise: 0 });
      expect((await receivables()).fromCustomers.totalPaise).toBeGreaterThan(0);
    });

    it('keys the money on the event day, not the day the booking was taken', async () => {
      await booking(inDays(-40));
      // Taken today, for an event forty days ago: outside the default thirty-day window …
      expect((await summary()).income.bookings).toBe(0);
      // … and inside a window that reaches it.
      expect((await summary(`?from=${inDays(-45)}&to=${todayIst()}`)).income.bookings).toBe(1);
    });
  });

  // ------------------------------------------------------- extra charges and repairs

  describe('money that arrives after the job', () => {
    /**
     * The rental side of the house, because that is where extra charges and repairs come from. A
     * second vendor is used rather than the DJ above: a tent vendor gets the rental service that
     * booking lines, returns and damage reports all hang off.
     */
    const tent = async () => {
      const v = await makeVendor('9844444444', 'Shree Tent House', 'tent');
      const cats = (await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items;
      const furniture = cats.find((c: { key: string }) => c.key === 'furniture').id;
      const chair = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000,
        totalQty: 100, depositPaise: 500, damagePaise: 30_000, missingPaise: 50_000,
      }).expect(201)).body;
      const svc = (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id])).id;

      const DAY = inDays(3);
      const event = (await as(customerToken).post('/v1/events', {
        title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId,
        venueAddress: '14 Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
      }).expect(201)).body;
      const id = (await as(customerToken).post('/v1/engine-bookings', {
        eventId: event.id, serviceId: svc, startsAt: at(DAY, '10:00'), endsAt: at(inDays(4), '10:00'),
        lines: [{ itemId: chair.id, qty: 20 }],
      }).expect(201)).body.id as string;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      await as(customerToken).post(`/v1/bookings/${id}/pay/dev`).expect(200);

      const lineId = (await as(v.token).get(`/v1/partner/bookings/${id}/rental`).expect(200)).body.lines[0].id as string;
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/dispatch`, { lines: [{ lineId, qty: 20 }] }).expect(200);
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/deliver`, { lines: [{ lineId, qty: 20 }] }).expect(200);
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/return`, { lines: [{ lineId, returned: 17, damaged: 3, missing: 0 }] }).expect(200);
      // Verifying the count is what moves the three broken chairs into the damaged bucket; a repair
      // has nothing to mend until it has.
      await as(v.token).post(`/v1/partner/bookings/${id}/rental/verify`).expect(200);
      // Same reason as above: a P&L reports on work already done.
      await t.db.query('UPDATE bookings SET day = $2 WHERE id = $1', [id, inDays(-3)]);
      return { ...v, bookingId: id, lineId };
    };

    const openReport = (v: { token: string; bookingId: string }, lineId: string) =>
      as(v.token).post(`/v1/partner/bookings/${v.bookingId}/damage-reports`, {
        kind: 'damage', category: 'broken', description: 'Two legs snapped off', lineId, qty: 3,
      }).expect(201);

    it('a rental deposit is held, never counted as income', async () => {
      const v = await tent();
      const s = await summary('', v.token);
      // 20 chairs at ₹5 deposit each.
      expect(s.held.depositsPaise).toBe(10_000);
      expect(s.income.netRevenuePaise).toBe((await row(v.bookingId)).amount_paise);
    });

    it('counts a charge the customer agreed to, and not one they have only been asked for', async () => {
      const v = await tent();
      // Counting three chairs back broken raises a damage charge of its own, which nobody has
      // agreed to yet. So the starting point is: money claimed, no money earned.
      const claimed = (await receivables(v.token)).unagreedCharges;
      expect(claimed.count).toBeGreaterThan(0);
      const before = await summary('', v.token);
      expect(before.income.extraChargesPaise).toBe(0);

      const report = (await openReport(v, v.lineId)).body;
      const raised = (await as(v.token).post(`/v1/partner/damage-reports/${report.id}/charge`, { amountPaise: 90_000 }).expect(201)).body;
      /**
       * The report's charge **takes over** the counted return's for the same three chairs rather
       * than adding to it, so what the customer is being asked for does not move. Before Phase E's
       * reconciliation both stood and this total doubled — two charges, each perfectly ordinary on
       * its own, for one set of broken chairs.
       */
      expect((await receivables(v.token)).unagreedCharges).toMatchObject({
        amountPaise: claimed.amountPaise, count: claimed.count,
      });
      // Proposed is an opinion, not income.
      expect((await summary('', v.token)).income.extraChargesPaise).toBe(0);

      await as(customerToken).post(`/v1/bookings/${v.bookingId}/charges/${raised.chargeId}`, { decision: 'accept' }).expect(200);
      const agreed = await summary('', v.token);
      expect(agreed.income.extraChargesPaise).toBe(90_000);
      expect(agreed.income.netRevenuePaise).toBe(before.income.netRevenuePaise + 90_000);
      // Agreed money has left the claimed column; the count's charge was waived when the report
      // took it over, so nothing is still merely claimed.
      expect((await receivables(v.token)).unagreedCharges.amountPaise).toBe(0);
    });

    it('a finished repair is a cost; one still in progress has not cost anything yet', async () => {
      const v = await tent();
      const report = (await openReport(v, v.lineId)).body;

      await as(v.token).post(`/v1/partner/damage-reports/${report.id}/repair`, { status: 'in_progress' }).expect(200);
      expect((await summary('', v.token)).expenses.repairPaise).toBe(0);

      await as(v.token).post(`/v1/partner/damage-reports/${report.id}/repair`, { status: 'repaired', expensePaise: 45_000 }).expect(200);
      const s = await summary('', v.token);
      expect(s.expenses.repairPaise).toBe(45_000);
      expect(s.expenses.byCategory).toContainEqual({ category: 'damage_repair', amountPaise: 45_000, count: 1, derived: true });
    });

    it('promotion that was paid for is a cost; a free grant is not', async () => {
      const plans = (await as(token).get('/v1/partner/featured').expect(200)).body.plans;
      const order = (await as(token).post(`/v1/partner/featured/plans/${plans[0].id}/order`).expect(200)).body;
      await as(token)
        .post('/v1/partner/featured/verify', {
          razorpayOrderId: order.orderId, razorpayPaymentId: 'pay_f1', razorpaySignature: FakeGateway.sign(order.orderId, 'pay_f1'),
        })
        .expect(200);

      const s = await summary();
      expect(s.expenses.promotionPaise).toBe(plans[0].pricePaise);
      // A grant costs the vendor nothing, and must not appear beside what they actually paid.
      await t.db.query(`INSERT INTO featured_purchases (vendor_id, days, amount_paise, status) VALUES ($1, 7, 0, 'granted')`, [vendorId]);
      expect((await summary()).expenses.promotionPaise).toBe(plans[0].pricePaise);
    });
  });

  // ---------------------------------------------------------------- expenses

  describe('the expense book', () => {
    it('a cost typed in comes straight off the profit', async () => {
      await booking(inDays(-3));
      const before = await summary();

      const e = (await addExpense({ ...SPEND, payee: 'Shanti Petrol Pump', note: 'Diesel for the tempo' }).expect(201)).body;
      expect(e).toMatchObject({ category: 'fuel', amountPaise: 500_000, spentOn: todayIst(), paymentMethod: 'cash' });

      const after = await summary();
      expect(after.expenses.recordedPaise).toBe(500_000);
      expect(after.expenses.totalPaise).toBe(before.expenses.totalPaise + 500_000);
      expect(after.profit.netProfitPaise).toBe(before.profit.netProfitPaise - 500_000);
      // Revenue is untouched: an expense is not a refund.
      expect(after.income.netRevenuePaise).toBe(before.income.netRevenuePaise);
    });

    it('the breakdown adds up to the total, and the derived costs are marked as such', async () => {
      await booking(inDays(-3));
      await addExpense(SPEND).expect(201);
      await addExpense({ category: 'staff', amountPaise: 200_000, spentOn: inDays(-2) }).expect(201);

      const s = await summary();
      expect(s.expenses.byCategory.reduce((a: number, c: { amountPaise: number }) => a + c.amountPaise, 0)).toBe(s.expenses.totalPaise);
      // Biggest first, and the commission is derived so the app knows not to offer an edit.
      expect(s.expenses.byCategory[0].amountPaise).toBeGreaterThanOrEqual(s.expenses.byCategory.at(-1).amountPaise);
      expect(s.expenses.byCategory.find((c: { category: string }) => c.category === 'commission')).toMatchObject({ derived: true });
      expect(s.expenses.byCategory.find((c: { category: string }) => c.category === 'fuel')).toMatchObject({ derived: false, count: 1 });
    });

    it('is dated by the day the money left, not the day it was typed in', async () => {
      await addExpense({ ...SPEND, spentOn: inDays(-40) }).expect(201);
      expect((await summary()).expenses.recordedPaise).toBe(0);
      expect((await summary(`?from=${inDays(-45)}&to=${todayIst()}`)).expenses.recordedPaise).toBe(500_000);
    });

    it('lists, filters and pages the book, with the total for the filter', async () => {
      await addExpense(SPEND).expect(201);
      await addExpense({ category: 'staff', amountPaise: 200_000, spentOn: inDays(-1) }).expect(201);

      const all = (await as(token).get('/v1/partner/finance/expenses').expect(200)).body;
      expect(all).toMatchObject({ total: 2, totalPaise: 700_000, page: 1 });
      // Newest first.
      expect(all.items.map((i: { category: string }) => i.category)).toEqual(['fuel', 'staff']);

      const fuel = (await as(token).get('/v1/partner/finance/expenses?category=fuel').expect(200)).body;
      expect(fuel).toMatchObject({ total: 1, totalPaise: 500_000 });
      expect((await as(token).get('/v1/partner/finance/expenses?page=2').expect(200)).body.items).toEqual([]);
    });

    it('changes only what the patch names, and leaves the rest alone', async () => {
      const e = (await addExpense({ ...SPEND, note: 'Diesel for the tempo' }).expect(201)).body;
      const patched = (await as(token).patch(`/v1/partner/finance/expenses/${e.id}`, { amountPaise: 450_000 }).expect(200)).body;
      expect(patched).toMatchObject({ amountPaise: 450_000, note: 'Diesel for the tempo', category: 'fuel' });
      expect((await summary()).expenses.recordedPaise).toBe(450_000);

      await as(token).delete(`/v1/partner/finance/expenses/${e.id}`).expect(204);
      expect((await summary()).expenses.recordedPaise).toBe(0);
      await as(token).patch(`/v1/partner/finance/expenses/${e.id}`, { amountPaise: 1 }).expect(404);
    });

    it('can be pinned to one of the vendor’s own bookings, and to nobody else’s', async () => {
      const mine = await booking(inDays(-3));
      const e = (await addExpense({ ...SPEND, bookingId: mine }).expect(201)).body;
      expect(e.bookingId).toBe(mine);

      const other = await makeVendor('9855555555', 'Rival DJ');
      const theirs = (await t.db.one(t.db, 'SELECT id FROM bookings WHERE vendor_id = $1', [other.id]))?.id;
      // There is none yet, so the check is made against a booking that exists and is not theirs:
      // this vendor's booking, offered by the other vendor.
      const refused = (await addExpense({ ...SPEND, bookingId: mine }, other.token).expect(400)).body.error;
      expect(refused).toMatchObject({ code: 'BOOKING_NOT_FOUND', field: 'bookingId' });
      expect(theirs).toBeUndefined();
    });

    it('refuses a day that has not happened, a date before the business existed, and a nonsense amount', async () => {
      expect((await addExpense({ ...SPEND, spentOn: inDays(1) }).expect(400)).body.error.field).toBe('spentOn');
      expect((await addExpense({ ...SPEND, spentOn: '2019-12-31' }).expect(400)).body.error.field).toBe('spentOn');
      await addExpense({ ...SPEND, amountPaise: 0 }).expect(400);
      await addExpense({ ...SPEND, amountPaise: 100_000_001 }).expect(400);
      await addExpense({ ...SPEND, category: 'bribes' }).expect(400);
      await addExpense({ ...SPEND, paymentMethod: 'crypto' }).expect(400);
      // Nothing was created by any of them.
      expect((await as(token).get('/v1/partner/finance/expenses').expect(200)).body.total).toBe(0);
    });

    /**
     * The bill is attached the way damage evidence is: Cloudinary's signed reply, checked against
     * the vendor's own folder. So three different lies are refused — somebody else's file, a file
     * nobody uploaded, and a path trying to climb out of the folder.
     */
    it('only accepts a receipt the vendor really uploaded', async () => {
      const cloudinary = t.app.get(CloudinaryService);
      const signed = (publicId: string) => ({ publicId, version: 1, signature: signParams({ public_id: publicId, version: 1 }, 'test-secret') });
      const folder = cloudinary.folderFor(vendorId, 'photo');

      const other = await makeVendor('9855555555', 'Rival DJ');
      await addExpense({ ...SPEND, receipt: signed(`${cloudinary.folderFor(other.id, 'photo')}/bill`) }).expect(403);
      await addExpense({ ...SPEND, receipt: signed(`${folder}/../../elsewhere/bill`) }).expect(403);
      await addExpense({ ...SPEND, receipt: { publicId: `${folder}/bill`, version: 1, signature: 'a'.repeat(40) } }).expect(403);

      const mine = `${folder}/bill`;
      const saved = (await addExpense({ ...SPEND, receipt: signed(mine) }).expect(201)).body;
      expect(saved.receiptPhotoId).toBe(mine);
      // And it can be taken off again.
      expect((await as(token).patch(`/v1/partner/finance/expenses/${saved.id}`, { receipt: null }).expect(200)).body.receiptPhotoId).toBeNull();
    });
  });

  // ------------------------------------------------------- repeating costs

  /**
   * The schedule, the sweep, and the wiring between them.
   *
   * The dullest test here is the first one, and it is the reason the block exists: the service and
   * the controller were written, tested as arithmetic and never named in a module, so every one of
   * these routes answered 404 on a running server and nothing failed. Phase E's escalation queue
   * went out the same way. So every assertion below goes over HTTP, and the sweep is reached
   * through `BookingsService.sweep` — the app's only scheduler — rather than by calling `writeDue`
   * directly, because "the sweep runs it" is the part that was missing.
   */
  describe('costs that come round every month', () => {
    /** The 1st of the month now in progress: a start that is behind today on every day but one. */
    const firstOfMonth = () => `${todayIst().slice(0, 8)}01`;
    /** Noon India time on a given day of the month now in progress. */
    const onDay = (day: number) => new Date(`${todayIst().slice(0, 8)}${String(day).padStart(2, '0')}T12:00:00+05:30`);
    const RENT = { category: 'rent', amountPaise: 800_000, payee: 'Godown, Rajrooppur' };
    /** Due today, started this month: one row, and nothing from the months before it. */
    const dueToday = () => ({ ...RENT, dayOfMonth: Number(todayIst().slice(8, 10)), startsOn: firstOfMonth() });

    const sweep = (now?: Date) => t.app.get(BookingsService).sweep(now);
    const addSchedule = (body: object, tok = token) => as(tok).post('/v1/partner/finance/recurring', body);
    const book = async (tok = token) => (await as(tok).get('/v1/partner/finance/expenses').expect(200)).body;

    it('is reachable over HTTP, and one sweep turns a schedule into an ordinary expense', async () => {
      const list = (await as(token).get('/v1/partner/finance/recurring').expect(200)).body;
      expect(list.items).toEqual([]);

      const s = (await addSchedule(dueToday()).expect(201)).body;
      expect(s).toMatchObject({ category: 'rent', amountPaise: 800_000, isActive: true, startsOn: firstOfMonth() });

      expect(await sweep()).toMatchObject({ recurring: 1 });

      // An ordinary row in the book: the P&L, the ledger and the export cannot tell it from a typed one.
      const after = await book();
      expect(after).toMatchObject({ total: 1, totalPaise: 800_000 });
      expect(after.items[0]).toMatchObject({ category: 'rent', amountPaise: 800_000, spentOn: todayIst(), payee: 'Godown, Rajrooppur' });
      expect((await summary()).expenses.recordedPaise).toBe(800_000);

      // And the book's history records it the same way, so no money appears without an entry.
      const events = (await t.db.query<{ event: string; data: { recurringId: string } }>(
        'SELECT event, data FROM vendor_expense_events WHERE vendor_id = $1', [vendorId],
      )).rows;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ event: 'recorded', data: { recurringId: s.id } });

      // The schedule says what it has done, so the app can show "last written on".
      const listed = (await as(token).get('/v1/partner/finance/recurring').expect(200)).body.items[0];
      expect(listed).toMatchObject({ id: s.id, writtenCount: 1, lastWrittenOn: todayIst() });
    });

    it('writes this month’s rent once, however many sweeps run', async () => {
      await addSchedule(dueToday()).expect(201);

      // Two at once is the case the unique index exists for: one of them finds the row already
      // there and writes nothing, rather than both counting it as theirs.
      const both = await Promise.all([sweep(), sweep()]);
      expect(both[0].recurring + both[1].recurring).toBe(1);
      expect(await sweep()).toMatchObject({ recurring: 0 });
      expect(await book()).toMatchObject({ total: 1, totalPaise: 800_000 });
    });

    it('never writes a month before its day has arrived', async () => {
      // Due on the 28th, starting this month: on the 10th there is nothing to write, and the
      // months before it are all before the schedule existed.
      await addSchedule({ ...RENT, dayOfMonth: 28, startsOn: firstOfMonth() }).expect(201);
      expect(await sweep(onDay(10))).toMatchObject({ recurring: 0 });
      expect(await book()).toMatchObject({ total: 0 });

      expect(await sweep(onDay(28))).toMatchObject({ recurring: 1 });
      // Read in SQL rather than from the book: on any day before the 28th the row this just wrote
      // is dated ahead of today, and a report refuses to cover days that have not happened.
      const written = (await t.db.query<{ d: string }>(
        `SELECT to_char(spent_on, 'YYYY-MM-DD') AS d FROM vendor_expenses WHERE vendor_id = $1`, [vendorId],
      )).rows;
      expect(written.map((r) => r.d)).toEqual([`${todayIst().slice(0, 8)}28`]);
    });

    it('a schedule that has not started yet writes nothing, and can still be called off', async () => {
      const later = (await addSchedule({ ...RENT, dayOfMonth: 1, startsOn: inDays(40) }).expect(201)).body;
      expect(await sweep()).toMatchObject({ recurring: 0 });

      // Stopping one that never ran must not end it before it begins — the table refuses that.
      const stopped = (await as(token).delete(`/v1/partner/finance/recurring/${later.id}`).expect(200)).body;
      expect(stopped).toMatchObject({ isActive: false, endsOn: inDays(40) });
      expect(await book()).toMatchObject({ total: 0 });
    });

    it('changes what happens next month, and leaves what it already wrote alone', async () => {
      const s = (await addSchedule(dueToday()).expect(201)).body;
      await sweep();

      const patched = (await as(token).patch(`/v1/partner/finance/recurring/${s.id}`, { amountPaise: 950_000 }).expect(200)).body;
      expect(patched).toMatchObject({ amountPaise: 950_000, payee: 'Godown, Rajrooppur' });
      // The rent already in the book is an expense the vendor may correct one at a time; a schedule
      // does not reach back into a month whose profit has been read.
      expect(await book()).toMatchObject({ total: 1, totalPaise: 800_000 });

      // Stopping it leaves that row where it is, and writes no more.
      const stopped = (await as(token).delete(`/v1/partner/finance/recurring/${s.id}`).expect(200)).body;
      expect(stopped).toMatchObject({ isActive: false, endsOn: todayIst() });
      expect(await sweep()).toMatchObject({ recurring: 0 });
      expect(await book()).toMatchObject({ total: 1, totalPaise: 800_000 });
    });

    it('refuses a day that is not a day, a category that is not one, and an end before the start', async () => {
      await addSchedule({ ...RENT, dayOfMonth: 0, startsOn: todayIst() }).expect(400);
      await addSchedule({ ...RENT, dayOfMonth: 32, startsOn: todayIst() }).expect(400);
      await addSchedule({ ...RENT, dayOfMonth: 5, startsOn: todayIst(), category: 'bribes' }).expect(400);
      await addSchedule({ ...RENT, dayOfMonth: 5, startsOn: todayIst(), amountPaise: 0 }).expect(400);
      expect((await addSchedule({ ...RENT, dayOfMonth: 5, startsOn: inDays(10), endsOn: inDays(5) }).expect(400)).body.error)
        .toMatchObject({ code: 'VALIDATION', field: 'endsOn' });

      /**
       * And the same end, arriving as a PATCH that never mentions the start. Only the table's own
       * CHECK stood between this and a row that ends before it begins, and a constraint reached
       * through the API is a 500 for what is a correctable typo.
       */
      const s = (await addSchedule({ ...RENT, dayOfMonth: 5, startsOn: inDays(10) }).expect(201)).body;
      expect((await as(token).patch(`/v1/partner/finance/recurring/${s.id}`, { endsOn: inDays(5) }).expect(400)).body.error)
        .toMatchObject({ code: 'VALIDATION', field: 'endsOn' });
      expect((await as(token).get('/v1/partner/finance/recurring').expect(200)).body.items).toHaveLength(1);
    });

    it('is one vendor’s own, and the sweep keeps it that way', async () => {
      const mine = (await addSchedule(dueToday()).expect(201)).body;
      const other = await makeVendor('9855555555', 'Rival DJ');
      await addSchedule({ ...dueToday(), amountPaise: 400_000, payee: 'Their shed' }, other.token).expect(201);

      expect(await sweep()).toMatchObject({ recurring: 2 });
      expect(await book()).toMatchObject({ total: 1, totalPaise: 800_000 });
      expect(await book(other.token)).toMatchObject({ total: 1, totalPaise: 400_000 });

      // Somebody else's schedule is the same 404 as one that was never real.
      expect((await as(other.token).get('/v1/partner/finance/recurring').expect(200)).body.items).toHaveLength(1);
      await as(other.token).patch(`/v1/partner/finance/recurring/${mine.id}`, { amountPaise: 1 }).expect(404);
      await as(other.token).delete(`/v1/partner/finance/recurring/${mine.id}`).expect(404);
      await as(token).patch(`/v1/partner/finance/recurring/${mine.id}`, { amountPaise: 850_000 }).expect(200);
    });

    it('needs a partner token, and a vendor profile', async () => {
      await t.http().get('/v1/partner/finance/recurring').expect(401);
      await as(customerToken).get('/v1/partner/finance/recurring').expect(403);
      const fresh = (await t.login('9866666666', 'partner')).body.accessToken;
      await as(fresh).get('/v1/partner/finance/recurring').expect(404);
    });

    /**
     * The clock arithmetic, stated on its own: the 31st of February does not exist, and a sweep
     * that has not run for a week must catch up without inventing a quarter of back-dated rent.
     */
    it('clamps a short month and bounds the catch-up window', () => {
      expect(dueDay(2027, 2, 31)).toBe('2027-02-28');
      expect(dueDay(2028, 2, 31)).toBe('2028-02-29');
      expect(dueDay(2027, 4, 31)).toBe('2027-04-30');
      expect(dueDay(2027, 4, 5)).toBe('2027-04-05');

      expect(monthsToCheck('2027-01-15')).toEqual([
        { year: 2026, month1: 11 }, { year: 2026, month1: 12 }, { year: 2027, month1: 1 },
      ]);
    });
  });

  // ------------------------------------------------------------- receivables

  describe('what is still owed', () => {
    /**
     * A slot booking's balance is never payable in the app — `startPayment` refuses it — so it is
     * money to collect on the day, and after the day nothing here can know whether it was. It is
     * shown while the booking is live and dropped once the sweep completes it, rather than left to
     * accumulate into a figure that only ever grows.
     */
    it('shows a slot balance as money to collect on the day, and stops once the day is past', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);

      const r = await receivables();
      expect(r.fromCustomers.totalPaise).toBe(b.amount_paise - b.advance_paise);
      expect(r.fromCustomers.items[0]).toMatchObject({ id, kind: 'collect_at_event', outstandingPaise: b.amount_paise - b.advance_paise });

      await t.app.get(BookingsService).sweep();
      expect((await receivables()).fromCustomers).toMatchObject({ totalPaise: 0, count: 0 });
    });

    /**
     * And now the vendor can say they were paid.
     *
     * Before this there was no way to record it: `cash.record` refused anything that was not a
     * `pay_mode = 'cash'` booking, so a slot balance handed over at the event was confirmed by
     * nothing and sat in the list until the sweep dropped it. The vendor was left looking at money
     * they were already holding.
     */
    it('drops a slot balance the vendor has recorded taking in hand', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      const balance = b.amount_paise - b.advance_paise;
      expect((await receivables()).fromCustomers.totalPaise).toBe(balance);

      // Half now…
      await as(token).post(`/v1/partner/bookings/${id}/cash`, { kind: 'balance', amountPaise: Math.round(balance / 2) }).expect(200);
      expect((await receivables()).fromCustomers.totalPaise).toBe(balance - Math.round(balance / 2));

      // …and the rest. Nothing is owed, so nothing is listed.
      await as(token).post(`/v1/partner/bookings/${id}/cash`, { kind: 'balance', amountPaise: balance - Math.round(balance / 2) }).expect(200);
      expect((await receivables()).fromCustomers).toMatchObject({ totalPaise: 0, count: 0 });
    });

    /** The advance went through the gateway, so only the rest is ever collectable in hand. */
    it('will not let a vendor record more cash than the slot balance', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      const err = (await as(token).post(`/v1/partner/bookings/${id}/cash`, {
        kind: 'balance', amountPaise: b.amount_paise,
      }).expect(400)).body.error;
      expect(err.code).toBe('CASH_TOO_MUCH');
    });

    /** A rental's balance is payable in the app, so cash against it would be a second answer. */
    it('still refuses cash on a booking that is paid online', async () => {
      const v = await makeVendor('9866666666', 'Tent Cash Test', 'tent');
      const cats = (await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items;
      const item = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Steel chair', categoryId: cats.find((c: { key: string }) => c.key === 'furniture').id,
        unit: 'piece', rentPaise: 1_000, totalQty: 50,
      }).expect(201)).body;
      const svc = (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id;
      const event = (await as(customerToken).post('/v1/events', {
        title: 'Shaadi', eventType: 'wedding', eventDate: inDays(25), cityId,
      }).expect(201)).body;
      const rental = (await as(customerToken).post('/v1/engine-bookings', {
        eventId: event.id, serviceId: svc, startsAt: `${inDays(25)}T10:00:00+05:30`, endsAt: `${inDays(26)}T10:00:00+05:30`,
        lines: [{ itemId: item.id, qty: 10 }],
      }).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${rental}/accept`).expect(200);
      await as(customerToken).post(`/v1/bookings/${rental}/pay/dev`).expect(200);

      expect((await as(v.token).post(`/v1/partner/bookings/${rental}/cash`, { kind: 'balance', amountPaise: 1_000 }).expect(409)).body.error.code)
        .toBe('NOT_CASH_BOOKING');
    });

    /** A rental is different: its balance *is* payable in the app, so what is left is really owed. */
    it('a rental balance is owed until it is paid, and then it is not', async () => {
      const v = await makeVendor('9877777777', 'Shree Tent House', 'tent');
      const cats = (await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items;
      const item = (await as(v.token).post('/v1/partner/inventory', {
        name: 'Plastic chair', categoryId: cats.find((c: { key: string }) => c.key === 'furniture').id,
        unit: 'piece', rentPaise: 100_000, totalQty: 100, depositPaise: 500,
      }).expect(201)).body;
      const svc = (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id])).id;
      const DAY = inDays(5);
      const event = (await as(customerToken).post('/v1/events', {
        title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId,
        venueAddress: '14 Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
      }).expect(201)).body;
      const id = (await as(customerToken).post('/v1/engine-bookings', {
        eventId: event.id, serviceId: svc, startsAt: at(DAY, '10:00'), endsAt: at(inDays(6), '10:00'),
        lines: [{ itemId: item.id, qty: 10 }],
      }).expect(201)).body.id as string;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      await as(customerToken).post(`/v1/bookings/${id}/pay/dev`).expect(200);

      const b = await row(id);
      const owed = (await receivables(v.token)).fromCustomers;
      expect(owed.items[0]).toMatchObject({ id, kind: 'balance_due', outstandingPaise: b.amount_paise - b.advance_paise });

      await as(customerToken).post(`/v1/bookings/${id}/pay/dev?part=balance`).expect(200);
      expect((await receivables(v.token)).fromCustomers).toMatchObject({ totalPaise: 0, count: 0 });
    });

    it('a cash booking owes the whole price until the vendor records taking it', async () => {
      await as(token).patch(`/v1/partner/services/${serviceId}`, { cashAllowed: true }).expect(200);
      const id = await booking(inDays(-3), { cash: true });

      const r = await receivables();
      expect(r.fromCustomers.items[0]).toMatchObject({ id, payMode: 'cash', outstandingPaise: PRICE });
    });

    it('a payout that has not landed is money owed by EventSeva', async () => {
      const online = await booking(inDays(-3));
      await t.app.get(BookingsService).sweep();

      const payout = await t.db.one<{ amount_paise: number }>(t.db, 'SELECT amount_paise FROM payouts WHERE booking_id = $1', [online]);
      const r = await receivables();
      expect(r.payouts).toMatchObject({ scheduledPaise: payout!.amount_paise, count: 1, heldPaise: 0, failedPaise: 0 });
      expect(r.payouts.nextReleaseAt).toBeTruthy();
      expect(r.commissionDue).toMatchObject({ amountPaise: 0, count: 0 });
    });

    /**
     * The other direction. A cash booking leaves the vendor holding EventSeva's commission, so it
     * becomes a due — and the moment there is a payout to take it out of, it is taken. Both halves
     * are checked here because a dashboard that showed the due after it had been recovered would
     * have the vendor paying it twice.
     */
    it('commission on a cash booking is owed back, until a payout takes it', async () => {
      await as(token).patch(`/v1/partner/services/${serviceId}`, { cashAllowed: true }).expect(200);
      const cash = await booking(inDays(-3), { cash: true });
      await t.app.get(BookingsService).sweep();

      const due = await row(cash);
      const owing = await receivables();
      expect(owing.commissionDue).toMatchObject({ amountPaise: due.commission_paise, count: 1 });
      // Cash raises no payout: the vendor already has the money.
      expect(await t.db.one(t.db, 'SELECT id FROM payouts WHERE booking_id = $1', [cash])).toBeUndefined();
      expect(owing.payouts.totalPaise).toBe(0);

      const online = await booking(inDays(-4));
      await t.app.get(BookingsService).sweep();

      const settled = await receivables();
      expect(settled.commissionDue).toMatchObject({ amountPaise: 0, count: 0 });
      // And the payout that is owed is already net of it.
      const payout = await t.db.one<{ amount_paise: number; dues_deducted_paise: number }>(
        t.db, 'SELECT amount_paise, dues_deducted_paise FROM payouts WHERE booking_id = $1', [online],
      );
      expect(payout!.dues_deducted_paise).toBe(due.commission_paise);
      expect(settled.payouts.scheduledPaise).toBe(payout!.amount_paise);
    });
  });

  // ------------------------------------------------------------- the window

  describe('the window', () => {
    it('refuses a range that is backwards, in the future, or longer than a year', async () => {
      const bad = (q: string) => as(token).get(`/v1/partner/finance/summary${q}`).expect(400);
      expect((await bad(`?from=${inDays(-1)}&to=${inDays(-5)}`)).body.error.field).toBe('from');
      expect((await bad(`?to=${inDays(1)}`)).body.error.field).toBe('to');
      expect((await bad(`?from=${inDays(-400)}&to=${todayIst()}`)).body.error.field).toBe('from');
      await as(token).get(`/v1/partner/finance/summary?from=${inDays(-365)}&to=${todayIst()}`).expect(200);
    });

    it('gives every month in the range a row, including the ones with nothing in them', async () => {
      await booking(inDays(-3));
      await addExpense(SPEND).expect(201);

      const s = await summary(`?from=${inDays(-100)}&to=${todayIst()}`);
      expect(s.monthly.length).toBeGreaterThanOrEqual(4);
      expect(s.monthly.map((m: { month: string }) => m.month)).toEqual([...s.monthly.map((m: { month: string }) => m.month)].sort());
      // The months add up to the totals, so the chart and the headline can never disagree.
      const sum = (k: string) => s.monthly.reduce((a: number, m: Record<string, number>) => a + m[k], 0);
      expect(sum('revenuePaise')).toBe(s.income.netRevenuePaise);
      expect(sum('expensesPaise')).toBe(s.expenses.totalPaise);
      expect(sum('profitPaise')).toBe(s.profit.netProfitPaise);
    });

    it('says nothing rather than zero when there is nothing to divide by', async () => {
      const s = await summary();
      expect(s.income.netRevenuePaise).toBe(0);
      expect(s.profit).toEqual({
        grossBookingValuePaise: 0, capturedRevenuePaise: 0, refundsPaise: 0, vendorPayablePaise: 0,
        commissionPaise: 0, businessExpensesPaise: 0, estimatedOperatingProfitPaise: 0, netProfitPaise: 0,
        marginPercent: null,
      });
      expect(s.expenses.byCategory).toEqual([]);
      expect(s.monthly.every((m: { profitPaise: number }) => m.profitPaise === 0)).toBe(true);
    });

    it('reports the margin as a share of what came in', async () => {
      await booking(inDays(-3));
      await addExpense({ ...SPEND, amountPaise: 300_000 }).expect(201);
      const s = await summary();
      expect(s.profit.marginPercent).toBe(Math.round((s.profit.netProfitPaise / s.income.netRevenuePaise) * 1000) / 10);
    });
  });

  // ---------------------------------------------------------- whose money it is

  describe('authorization', () => {
    it('one vendor’s money never appears in another’s', async () => {
      await booking(inDays(-3));
      await addExpense(SPEND).expect(201);

      const other = await makeVendor('9855555555', 'Rival DJ');
      const theirs = await summary('', other.token);
      expect(theirs.income).toMatchObject({ bookings: 0, netRevenuePaise: 0 });
      expect(theirs.expenses.totalPaise).toBe(0);
      expect((await receivables(other.token)).fromCustomers.totalPaise).toBe(0);
      expect((await as(other.token).get('/v1/partner/finance/expenses').expect(200)).body.total).toBe(0);
    });

    it('another vendor’s expense is not there to read, change or delete', async () => {
      const e = (await addExpense(SPEND).expect(201)).body;
      const other = await makeVendor('9855555555', 'Rival DJ');
      await as(other.token).patch(`/v1/partner/finance/expenses/${e.id}`, { amountPaise: 1 }).expect(404);
      await as(other.token).delete(`/v1/partner/finance/expenses/${e.id}`).expect(404);
      // And it is untouched.
      expect((await as(token).get('/v1/partner/finance/expenses').expect(200)).body.items[0].amountPaise).toBe(500_000);
    });

    it('is not reachable from the customer app, or without a business profile', async () => {
      await as(customerToken).get('/v1/partner/finance/summary').expect(403);
      await t.http().get('/v1/partner/finance/summary').expect(401);

      const noProfile = (await t.login('9866666666', 'partner')).body.accessToken;
      expect((await as(noProfile).get('/v1/partner/finance/summary').expect(404)).body.error.code).toBe('VENDOR_NOT_FOUND');
    });
  });

  // ----------------------------------------------------- what the database refuses

  describe('the database’s own guarantees', () => {
    it('will not attach an expense to another vendor’s booking, even from SQL', async () => {
      const id = await booking(inDays(-3));
      const other = await makeVendor('9855555555', 'Rival DJ');
      const userId = (await t.db.one(t.db, 'SELECT user_id FROM vendors WHERE id = $1', [other.id])).user_id;
      await expect(
        t.db.query(
          `INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, booking_id, created_by)
           VALUES ($1, 'fuel', 1000, current_date, $2, $3)`,
          [other.id, id, userId],
        ),
      ).rejects.toThrow(/not this vendor/);
    });

    it('refuses an amount of zero or a category nobody defined, even from SQL', async () => {
      const userId = (await t.db.one(t.db, 'SELECT user_id FROM vendors WHERE id = $1', [vendorId])).user_id;
      const insert = (category: string, amount: number) =>
        t.db.query(
          `INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, created_by) VALUES ($1, $2, $3, current_date, $4)`,
          [vendorId, category, amount, userId],
        );
      await expect(insert('fuel', 0)).rejects.toThrow();
      await expect(insert('bribes', 1000)).rejects.toThrow();
    });

    /**
     * The book stays correctable; the record of what it has said does not. An expense that was
     * ₹5,000, became ₹500 and was then deleted has to leave all three facts behind, or a month's
     * profit can be rewritten after the fact with nothing to show for it.
     */
    it('keeps an unerasable record of every change to the book, including deletions', async () => {
      const e = (await addExpense({ ...SPEND, note: 'Diesel' }).expect(201)).body;
      await as(token).patch(`/v1/partner/finance/expenses/${e.id}`, { amountPaise: 50_000 }).expect(200);
      await as(token).delete(`/v1/partner/finance/expenses/${e.id}`).expect(204);

      const history = (await as(token).get('/v1/partner/finance/expenses/history').expect(200)).body.items;
      expect(history.map((h: { event: string }) => h.event)).toEqual(['removed', 'changed', 'recorded']);
      // The history outlives the row: the expense itself is gone.
      expect((await as(token).get('/v1/partner/finance/expenses').expect(200)).body.total).toBe(0);
      // And it still says what the amounts were on the way through.
      expect(history[2].data.amountPaise).toBe(500_000);
      expect(history[1].data.after.amountPaise).toBe(50_000);
      expect(history[0].data.amountPaise).toBe(50_000);

      const id = history[0].id;
      await expect(t.db.query(`UPDATE vendor_expense_events SET event = 'recorded' WHERE id = $1`, [id])).rejects.toThrow(/append-only/);
      await expect(t.db.query('DELETE FROM vendor_expense_events WHERE id = $1', [id])).rejects.toThrow(/append-only/);
    });

    it('one vendor cannot read another vendor’s history', async () => {
      await addExpense(SPEND).expect(201);
      const other = await makeVendor('9855555555', 'Rival DJ');
      expect((await as(other.token).get('/v1/partner/finance/expenses/history').expect(200)).body.items).toEqual([]);
    });
  });

  // ---------------------------------------------- booked against actually received

  describe('what was booked against what arrived', () => {
    it('counts only money the gateway actually took', async () => {
      // Accepted but never paid: booked at nothing, collected at nothing.
      await booking(inDays(-3), { pay: false });
      const none = await summary();
      expect(none.collected).toMatchObject({ onlinePaise: 0, capturedPaise: 0, netCollectedPaise: 0 });
      expect(none.booked.bookings).toBe(0);

      const id = await booking(inDays(-4));
      const b = await row(id);
      const s = await summary();
      expect(s.collected.onlinePaise).toBe(b.advance_paise);
      expect(s.booked.grossValuePaise).toBe(b.amount_paise);
      // The gap between the two is the whole point of showing both.
      expect(s.profit.capturedRevenuePaise).toBe(b.advance_paise);
      expect(s.profit.grossBookingValuePaise).toBe(b.amount_paise);
    });

    it('a payment that failed is not revenue, and neither is one still waiting', async () => {
      const id = await booking(inDays(-3));
      const before = (await summary()).collected.capturedPaise;
      // A second order on the same booking that was created and then failed.
      await t.db.query(
        `INSERT INTO payments (booking_id, type, amount_paise, razorpay_order_id, status)
         VALUES ($1, 'final', 900000, 'order_failed_1', 'failed'), ($1, 'final', 800000, 'order_open_1', 'created')`,
        [id],
      );
      expect((await summary()).collected.capturedPaise).toBe(before);
    });

    it('counts a cancelled booking’s value apart, and never as income', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      await t.db.query(`UPDATE bookings SET status = 'cancelled_by_customer' WHERE id = $1`, [id]);

      const s = await summary();
      expect(s.booked).toMatchObject({ bookings: 0, cancelled: 1, grossValuePaise: 0, cancelledValuePaise: b.amount_paise });
      expect(s.income.netRevenuePaise).toBe(0);
      expect(s.profit.estimatedOperatingProfitPaise).toBe(0);
    });

    it('a part refund comes off what was collected; a full one takes all of it', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      const paymentId = (await t.db.one<{ razorpay_payment_id: string }>(
        t.db, `SELECT razorpay_payment_id FROM payments WHERE booking_id = $1 AND status = 'paid'`, [id],
      ))!.razorpay_payment_id;

      const refund = (amount: number, n: number) =>
        t.db.query(
          `INSERT INTO refunds (booking_id, razorpay_payment_id, amount_paise, reason, status) VALUES ($1, $2, $3, 'cancellation', 'processed')`,
          [id, `${paymentId}_${n}`, amount],
        );

      await refund(Math.round(b.advance_paise / 4), 1);
      const part = await summary();
      expect(part.collected.refundedPaise).toBe(Math.round(b.advance_paise / 4));
      expect(part.collected.netCollectedPaise).toBe(b.advance_paise - Math.round(b.advance_paise / 4));

      await refund(b.advance_paise - Math.round(b.advance_paise / 4), 2);
      const full = await summary();
      expect(full.collected.refundedPaise).toBe(b.advance_paise);
      expect(full.collected.netCollectedPaise).toBe(0);
    });

    /** A deposit comes back in full and was never income; it must not read as a loss. */
    it('a returned deposit is not a refund of revenue', async () => {
      const id = await booking(inDays(-3));
      await t.db.query(
        `INSERT INTO refunds (booking_id, razorpay_payment_id, amount_paise, reason, status) VALUES ($1, 'pay_dep', 250000, 'deposit_return', 'processed')`,
        [id],
      );
      const s = await summary();
      expect(s.collected.refundedPaise).toBe(0);
      expect(s.income.refundsPaise).toBe(0);
    });

    it('adds up the same whether it is read by day, by week or by month', async () => {
      await booking(inDays(-3));
      await booking(inDays(-20));
      await addExpense(SPEND).expect(201);

      const s = await summary();
      const sum = (rows: { profitPaise: number }[]) => rows.reduce((a, r) => a + r.profitPaise, 0);
      expect(s.series.daily).toHaveLength(30);
      expect(sum(s.series.daily)).toBe(s.profit.netProfitPaise);
      expect(sum(s.series.weekly)).toBe(s.profit.netProfitPaise);
      expect(sum(s.series.monthly)).toBe(s.profit.netProfitPaise);
      // A day nobody worked is a zero, not a gap.
      expect(s.series.daily.filter((d: { profitPaise: number }) => d.profitPaise === 0).length).toBeGreaterThan(0);
    });
  });

  // ------------------------------------------------------------- the money history

  describe('the ledger', () => {
    it('shows every kind of movement, newest first, with its direction', async () => {
      const id = await booking(inDays(-3));
      await addExpense(SPEND).expect(201);
      await t.app.get(BookingsService).sweep();

      const page = (await as(token).get(`/v1/partner/finance/transactions?from=${inDays(-29)}&to=${todayIst()}`).expect(200)).body;
      const kinds = page.items.map((x: { kind: string }) => x.kind);
      expect(kinds).toContain('payment');
      expect(kinds).toContain('expense');
      expect(kinds).toContain('payout');
      // Newest first.
      const times = page.items.map((x: { at: string }) => x.at);
      expect([...times].sort().reverse()).toEqual(times);
      // The money in and the money out are told apart.
      expect(page.items.find((x: { kind: string }) => x.kind === 'payment').direction).toBe('in');
      expect(page.items.find((x: { kind: string }) => x.kind === 'expense').direction).toBe('out');
      expect(page.items.find((x: { kind: string }) => x.kind === 'payment').bookingId).toBe(id);
    });

    it('filters by kind and pages', async () => {
      await booking(inDays(-3));
      for (let i = 0; i < 3; i += 1) await addExpense({ ...SPEND, amountPaise: 10_000 * (i + 1) }).expect(201);

      const onlyExpenses = (await as(token).get('/v1/partner/finance/transactions?kind=expense').expect(200)).body;
      expect(onlyExpenses.total).toBe(3);
      expect(onlyExpenses.items.every((x: { kind: string }) => x.kind === 'expense')).toBe(true);
      expect((await as(token).get('/v1/partner/finance/transactions?kind=payment').expect(200)).body.total).toBe(1);
      await as(token).get('/v1/partner/finance/transactions?kind=nonsense').expect(400);
    });

    it('is one vendor’s money and nobody else’s', async () => {
      await booking(inDays(-3));
      await addExpense(SPEND).expect(201);
      const other = await makeVendor('9855555555', 'Rival DJ');
      expect((await as(other.token).get('/v1/partner/finance/transactions').expect(200)).body.total).toBe(0);
    });

    it('downloads as a spreadsheet, with the formula characters made safe', async () => {
      await booking(inDays(-3));
      await addExpense({ ...SPEND, payee: '=cmd|calc' }).expect(201);

      const res = await as(token).get('/v1/partner/finance/export?what=expenses').expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment/);
      expect(res.text).toContain('spentOn,category,amountPaise');
      // A cell a spreadsheet would otherwise run as a formula is prefixed so it cannot be.
      expect(res.text).toContain(`,'=cmd|calc,`);
      // And Excel is told it is UTF-8, so a Hindi note is not mojibake.
      expect(res.text.startsWith('﻿')).toBe(true);

      const ledger = await as(token).get('/v1/partner/finance/export').expect(200);
      expect(ledger.text).toContain('at,kind,direction,amountPaise');

      // Another vendor's download is a header row and nothing else.
      const other = await makeVendor('9855555555', 'Rival DJ');
      expect((await as(other.token).get('/v1/partner/finance/export').expect(200)).text.trim().split('\r\n')).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------- reconciliation

  describe('reconciliation', () => {
    it('passes on books that are in order, and settles nothing while it looks', async () => {
      const id = await booking(inDays(-3));
      await t.app.get(BookingsService).sweep();
      const before = await t.db.one(t.db, 'SELECT amount_paise, status FROM payouts WHERE booking_id = $1', [id]);

      const r = (await as(token).get('/v1/partner/finance/reconciliation').expect(200)).body;
      expect(r.ok).toBe(true);
      expect(r.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
      expect(r.checks.map((c: { check: string }) => c.check)).toEqual([
        'confirmed_without_payment', 'refund_exceeds_capture', 'duplicate_payments',
        'duplicate_payouts', 'commission_deductions', 'payout_balance',
      ]);
      // Read-only: the payout it just looked at is exactly as it was.
      expect(await t.db.one(t.db, 'SELECT amount_paise, status FROM payouts WHERE booking_id = $1', [id])).toEqual(before);
    });

    it('catches a booking that became confirmed without anybody paying', async () => {
      const id = await booking(inDays(-3), { pay: false });
      await t.db.query(`UPDATE bookings SET status = 'confirmed' WHERE id = $1`, [id]);

      const r = (await as(token).get('/v1/partner/finance/reconciliation').expect(200)).body;
      expect(r.ok).toBe(false);
      const check = r.checks.find((c: { check: string }) => c.check === 'confirmed_without_payment');
      expect(check).toMatchObject({ ok: false, count: 1 });
      expect(check.sample).toEqual([id]);
    });

    it('catches a refund for more than was ever taken', async () => {
      const id = await booking(inDays(-3));
      const b = await row(id);
      await t.db.query(
        `INSERT INTO refunds (booking_id, razorpay_payment_id, amount_paise, reason, status) VALUES ($1, 'pay_x', $2, 'admin', 'processed')`,
        [id, b.amount_paise + 1],
      );
      const r = (await as(token).get('/v1/partner/finance/reconciliation').expect(200)).body;
      expect(r.checks.find((c: { check: string }) => c.check === 'refund_exceeds_capture')).toMatchObject({ ok: false, count: 1 });
    });

    /**
     * A duplicate webhook that was ignored leaves one row; one that was *written* leaves two. The
     * check exists for the second case — and the first line of defence is that the database will
     * not let it happen at all, which is what is worth proving here. Paying the same booking twice
     * over HTTP is likewise not double revenue.
     */
    it('a gateway payment cannot be recorded twice, from the API or from SQL', async () => {
      const id = await booking(inDays(-3));
      const paid = (await t.db.one<{ razorpay_payment_id: string }>(
        t.db, `SELECT razorpay_payment_id FROM payments WHERE booking_id = $1 AND status = 'paid'`, [id],
      ))!.razorpay_payment_id;
      const collected = (await summary()).collected.capturedPaise;

      await expect(
        t.db.query(
          `INSERT INTO payments (booking_id, type, amount_paise, razorpay_payment_id, razorpay_order_id, status, paid_at)
           VALUES ($1, 'advance', 1000, $2, 'order_dup', 'paid', now())`,
          [id, paid],
        ),
      ).rejects.toThrow(/duplicate key/);

      // And paying again over HTTP is refused rather than counted twice.
      await as(customerToken).post(`/v1/bookings/${id}/pay/dev`).expect(409);
      expect((await summary()).collected.capturedPaise).toBe(collected);
      expect((await as(token).get('/v1/partner/finance/reconciliation').expect(200)).body.ok).toBe(true);
    });

    it('is not reachable by another vendor, and finds nothing for one with no money', async () => {
      await booking(inDays(-3));
      const other = await makeVendor('9855555555', 'Rival DJ');
      const r = (await as(other.token).get('/v1/partner/finance/reconciliation').expect(200)).body;
      expect(r.ok).toBe(true);
      expect(r.checks.every((c: { count: number }) => c.count === 0)).toBe(true);
    });
  });
});
