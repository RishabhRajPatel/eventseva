// Phase H — admin intelligence: fraud detection, revenue, cities, categories, broadcasts, audit.
//
// Three things run through everything here.
//
// **A score is not a verdict.** The fraud tests check both halves of that: that the rules fire when
// they should, and — at least as carefully — that nothing anywhere in the module blocks, suspends
// or cancels anything on its own. A detector that is right 95% of the time and acts automatically
// is a system that ruins one wedding in twenty.
//
// **Two accounting bases are never mixed.** The revenue tests reconcile each headline figure
// against the rows it is derived from, and check that a payment taken in one month for an event in
// another lands in the right place on each basis — which is the mistake that makes a marketplace
// dashboard quietly wrong rather than obviously broken.
//
// **History has to outlive the person who made it.** The audit tests issue `UPDATE` and `DELETE`
// against the log directly, to prove the trigger refuses them rather than trusting that no service
// will ever try.
import { todayIst } from '../src/bookings/booking.rules';
import { MIN_SAMPLE } from '../src/insights/performance.service';
import { REVIEW_AT } from '../src/risk/risk.rules';
import { BroadcastsService, checkContent, MAX_SENDS_PER_DAY } from '../src/broadcasts/broadcasts.service';
import { BookingsService } from '../src/bookings/bookings.service';
import { redact, REDACTED } from '../src/admin/audit';
import { createTestApp, restoreLiveCategories, TestApp } from './helpers';

/** What the migrations leave behind, and therefore what these tests must leave behind too. */
let SEED_CATEGORIES: string[] = [];
let SEED_CITIES: string[] = [];
let SEED_CATEGORY_ROWS: Array<Record<string, unknown>> = [];

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const PRICE = 1_500_000;

describe('admin intelligence (Phase H)', () => {
  let t: TestApp;
  let cityId: number;
  let djCategory: number;
  let superAdmin: string;
  let support: string;
  let finance: string;
  let verifier: string;
  let vendorToken: string;
  let vendorId: string;
  let serviceId: string;
  let customerToken: string;
  let customerId: string;

  beforeAll(async () => {
    t = await createTestApp();
    SEED_CATEGORIES = (await t.db.query('SELECT slug FROM categories')).rows.map((r: { slug: string }) => r.slug);
    SEED_CATEGORY_ROWS = (await t.db.query(
      'SELECT id, name_en, name_hi, icon, sort_order, booking_type, template, group_key FROM categories',
    )).rows;
    SEED_CITIES = (await t.db.query('SELECT name FROM cities')).rows.map((r: { name: string }) => r.name);
  });
  afterAll(() => t.app.close());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
    put: (url: string, body: object = {}) => t.http().put(url).set('Authorization', `Bearer ${token}`).send(body),
    delete: (url: string) => t.http().delete(url).set('Authorization', `Bearer ${token}`),
  });

  beforeEach(async () => {
    await t.reset();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
    djCategory = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
    superAdmin = await t.adminLogin('super');
    support = await t.adminLogin('support');
    finance = await t.adminLogin('finance');
    verifier = await t.adminLogin('verifier');
    vendorToken = (await t.login('9811111111', 'partner')).body.accessToken;
    vendorId = (await as(vendorToken).post('/v1/partner/vendor', { businessName: 'Raj DJ', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    serviceId = (await as(vendorToken).post('/v1/partner/services', { title: 'Wedding DJ', pricePaise: PRICE, unit: 'per_event' }).expect(201)).body.id;
    const customer = await t.login('9822222222');
    customerToken = customer.body.accessToken;
    customerId = (await t.db.one(t.db, `SELECT id FROM users WHERE phone = '+919822222222'`)).id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [vendorId]);
  });

  /**
   * `reset()` empties the tables people and bookings live in; cities and categories are seed data
   * and survive it. These tests add subcategories, cities and coverage rows, so they clear up
   * after themselves — otherwise the second test to create "Sangeet DJ" gets a 409 from the first.
   */
  afterEach(async () => {
    await t.db.query('DELETE FROM city_categories');
    // Names, icons and booking rules as the migrations left them. `restoreLiveCategories` only puts
    // visibility back, and a spec that renames a seed row would otherwise poison every spec after it.
    for (const row of SEED_CATEGORY_ROWS) {
      await t.db.query(
        `UPDATE categories SET name_en = $2, name_hi = $3, icon = $4, sort_order = $5, booking_type = $6,
                template = $7, group_key = $8, parent_id = NULL, image_url = NULL
          WHERE id = $1`,
        [row.id, row.name_en, row.name_hi, row.icon, row.sort_order, row.booking_type, row.template, row.group_key],
      );
    }
    await t.db.query('DELETE FROM categories WHERE parent_id IS NOT NULL');
    await t.db.query('DELETE FROM categories WHERE slug <> ALL($1::text[])', [SEED_CATEGORIES]);
    await t.db.query('DELETE FROM cities WHERE name <> ALL($1::text[])', [SEED_CITIES]);
    await t.db.query('UPDATE cities SET is_active = true');
    await restoreLiveCategories(t.db);
  });

  let eventNo = 0;

  /**
   * A booking whose event has already happened.
   *
   * Revenue and performance are both reckoned on the event day, and neither will report on a day
   * that has not arrived — so a booking made for a wedding three weeks out is correctly invisible
   * to them. Anything testing money that has been *earned* therefore needs an event in the past,
   * which the API will not create directly (and should not), so the day is moved afterwards.
   */
  const pastBooking = async (opts: { pay?: boolean; daysAgo?: number } = {}) => {
    const id = await booking(opts);
    const day = inDays(-(opts.daysAgo ?? 3));
    await t.db.query('UPDATE bookings SET day = $2 WHERE id = $1', [id, day]);
    await t.db.query('UPDATE events SET event_date = $2 WHERE id = (SELECT event_id FROM bookings WHERE id = $1)', [id, day]);
    return id;
  };

  /** A booking, optionally paid for. */
  const booking = async (opts: { pay?: boolean; cust?: string; day?: string } = {}) => {
    const cust = opts.cust ?? customerToken;
    const event = (await as(cust).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: opts.day ?? inDays(20 + ++eventNo), cityId }).expect(201)).body;
    const id = (await as(cust).post('/v1/bookings', { eventId: event.id, vendorId, serviceId, slot: 'night' }).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    if (opts.pay !== false) await as(cust).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    return id;
  };

  // ============================================================ MODULE 1 — fraud detection

  describe('fraud detection', () => {
    const scan = () => as(superAdmin).post('/v1/admin/risk/scan').expect(200);

    it('publishes the rules, their weights and when each one fires', async () => {
      const r = (await as(support).get('/v1/admin/risk/rules').expect(200)).body;
      expect(r.reviewAt).toBe(REVIEW_AT);
      expect(r.rules).toHaveLength(8);
      // Every rule explains itself: a score nobody can account for is a score nobody should act on.
      for (const rule of r.rules) {
        expect(rule.fires).toEqual(expect.any(String));
        expect(rule.score).toBeGreaterThan(0);
        expect(['user', 'vendor']).toContain(rule.subject);
      }
    });

    it('finds nothing on an ordinary week', async () => {
      await booking();
      const r = (await scan()).body;
      expect(r.signalsNew).toBe(0);
      expect(r.casesOpened).toBe(0);
      expect((await as(support).get('/v1/admin/risk/subjects').expect(200)).body.items).toEqual([]);
    });

    /**
     * The false-positive test, and the most important one in this file. One cancelled booking, one
     * declined card and one coupon are what an ordinary month looks like. If the detector opens a
     * case on that, the queue fills with innocent people and stops being read.
     */
    it('does not flag a customer for ordinary bad luck', async () => {
      const id = await booking({ pay: false });
      await t.db.query(`UPDATE payments SET status = 'failed' WHERE booking_id = $1`, [id]);
      await as(customerToken).post(`/v1/bookings/${id}/cancel`, { reason: 'Date changed' }).expect(200);
      await booking();

      await scan();
      expect((await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items).toEqual([]);
    });

    it('flags repeated payment failures, and says what it counted', async () => {
      // Five declines in a day on one account: the rule's documented threshold.
      const id = await booking({ pay: false });
      for (let i = 0; i < 5; i++) {
        await t.db.query(
          `INSERT INTO payments (booking_id, type, amount_paise, razorpay_order_id, status)
           VALUES ($1, 'advance', 1000, 'order_fail_' || $2, 'failed')`,
          [id, i],
        );
      }
      await scan();

      const signals = (await as(support).get('/v1/admin/risk/signals?rule=payment_failures').expect(200)).body.items;
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({ subjectKind: 'user', subjectId: customerId, severity: 'medium' });
      expect(signals[0].evidence.failedPayments).toBeGreaterThanOrEqual(5);
      // Counts and ids only — no phone number, no card, no OTP.
      expect(JSON.stringify(signals[0].evidence)).not.toContain('9822222222');
    });

    it('flags a vendor who keeps cancelling confirmed bookings', async () => {
      for (let i = 0; i < 3; i++) {
        const id = await booking();
        await t.db.query(`UPDATE bookings SET status = 'cancelled_by_vendor', updated_at = now() WHERE id = $1`, [id]);
      }
      await scan();

      const signals = (await as(support).get('/v1/admin/risk/signals?kind=vendor').expect(200)).body.items;
      expect(signals[0]).toMatchObject({ rule: 'vendor_cancellations', subjectId: vendorId, severity: 'high' });
      expect(signals[0].evidence.cancellations).toBe(3);
    });

    it('running the detector twice does not count anything twice', async () => {
      for (let i = 0; i < 3; i++) {
        const id = await booking();
        await t.db.query(`UPDATE bookings SET status = 'cancelled_by_vendor', updated_at = now() WHERE id = $1`, [id]);
      }
      const first = (await scan()).body;
      const second = (await scan()).body;

      expect(first.signalsNew).toBeGreaterThan(0);
      // A score that grows every time somebody presses a button is not a score.
      expect(second.signalsNew).toBe(0);
      const n = await t.db.one<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM risk_signals');
      expect(n!.n).toBe(first.signalsNew);
    });

    /** Enough points to cross the review threshold opens a case — and exactly one. */
    const pushOverThreshold = async () => {
      await t.db.query(
        `INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to, evidence)
         VALUES ('vendor', $1, 'vendor_cancellations', 25, 'high', now() - interval '30 days', now(), '{"cancellations":4}'),
                ('vendor', $1, 'inventory_manipulation', 20, 'high', now() - interval '7 days', now(), '{"corrections":12}')`,
        [vendorId],
      );
    };

    it('opens one case above the threshold, and does not open a second', async () => {
      await pushOverThreshold();
      expect((await scan()).body.casesOpened).toBe(1);
      expect((await scan()).body.casesOpened).toBe(0);

      const cases = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items;
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({ subjectKind: 'vendor', subjectId: vendorId, score: 45, band: 'medium', status: 'open' });
    });

    it('a case carries the evidence it was opened on, and the rule that explains each signal', async () => {
      await pushOverThreshold();
      await scan();
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;

      const file = (await as(support).get(`/v1/admin/risk/cases/${id}`).expect(200)).body;
      expect(file.signals).toHaveLength(2);
      expect(file.signals[0].label).toEqual(expect.any(String));
      expect(file.signals[0].fires).toEqual(expect.any(String));
      expect(file.events[0]).toMatchObject({ event: 'opened' });
      // The subject block names who it is and nothing more: no phone number, no address.
      expect(file.subject).toMatchObject({ id: vendorId, name: 'Raj DJ' });
      expect(JSON.stringify(file.subject)).not.toContain('9811111111');
    });

    it('an investigation runs assign → note → decide, and the history keeps every step', async () => {
      await pushOverThreshold();
      await scan();
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;
      const supportId = (await t.db.one(t.db, `SELECT id FROM admin_users WHERE role = 'support'`)).id;

      await as(support).post(`/v1/admin/risk/cases/${id}/assign`, { adminId: supportId }).expect(200);
      await as(support).post(`/v1/admin/risk/cases/${id}/note`, { note: 'Called the vendor; two were the same customer.' }).expect(200);
      await as(support).post(`/v1/admin/risk/cases/${id}/investigate`).expect(200);
      const done = (await as(support).post(`/v1/admin/risk/cases/${id}/clear`, { note: 'Genuine — a van broke down.' }).expect(200)).body;

      expect(done).toMatchObject({ status: 'cleared', resolution: 'Genuine — a van broke down.' });
      expect(done.closedAt).not.toBeNull();
      expect(done.events.map((e: { event: string }) => e.event)).toEqual(['opened', 'assigned', 'note', 'investigating', 'cleared']);
    });

    it('a closed case cannot be quietly closed again with a different answer', async () => {
      await pushOverThreshold();
      await scan();
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;
      await as(support).post(`/v1/admin/risk/cases/${id}/clear`, { note: 'Nothing here.' }).expect(200);

      const second = await as(support).post(`/v1/admin/risk/cases/${id}/action-taken`, { note: 'Actually, blocked.' }).expect(409);
      expect(second.body.error.code).toBe('RISK_CASE_STATE');
      // And the first answer still stands.
      expect((await as(support).get(`/v1/admin/risk/cases/${id}`).expect(200)).body).toMatchObject({
        status: 'cleared', resolution: 'Nothing here.',
      });
    });

    it('case history cannot be rewritten, even from SQL', async () => {
      await pushOverThreshold();
      await scan();
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;

      await expect(t.db.query(`UPDATE risk_case_events SET note = 'nothing happened' WHERE case_id = $1`, [id])).rejects.toThrow(/append-only/);
      await expect(t.db.query(`DELETE FROM risk_case_events WHERE case_id = $1`, [id])).rejects.toThrow(/append-only/);
    });

    /**
     * The boundary the whole module rests on. A case is a reason for a person to look; it is not a
     * mechanism, and it must not have become one by accident.
     */
    it('deciding a case blocks nobody and suspends nothing', async () => {
      await pushOverThreshold();
      await scan();
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;

      await as(support).post(`/v1/admin/risk/cases/${id}/action-taken`, { note: 'Referred to the supply team.' }).expect(200);

      const vendor = await t.db.one<{ status: string }>(t.db, 'SELECT status FROM vendors WHERE id = $1', [vendorId]);
      const user = await t.db.one<{ is_blocked: boolean }>(t.db, 'SELECT is_blocked FROM users WHERE id = $1', [customerId]);
      expect(vendor!.status).toBe('approved');
      expect(user!.is_blocked).toBe(false);
      // And no booking was touched either.
      const live = await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM bookings WHERE status = 'cancelled_by_vendor'`);
      expect(live!.n).toBe(0);
    });

    it('a verifier has no business in an investigation, and nobody reaches it unauthenticated', async () => {
      await as(verifier).get('/v1/admin/risk/cases').expect(403);
      await as(verifier).get('/v1/admin/risk/subjects').expect(403);
      await t.http().get('/v1/admin/risk/cases').expect(401);
      await as(customerToken).get('/v1/admin/risk/cases').expect(401);
      await as(vendorToken).get('/v1/admin/risk/signals').expect(401);
      // Re-running the detector is a platform-wide job.
      await as(support).post('/v1/admin/risk/scan').expect(403);
    });
  });

  // ============================================================ MODULE 2 — revenue

  describe('revenue dashboard', () => {
    it('keeps gross booking value, collected cash and recognized income apart', async () => {
      const id = await pastBooking();
      await t.db.query(`UPDATE bookings SET status = 'completed' WHERE id = $1`, [id]);

      const r = (await as(finance).get('/v1/admin/revenue').expect(200)).body;
      const b = await t.db.one<{ amount: number; commission: number }>(
        t.db,
        'SELECT amount_paise AS amount, commission_paise AS commission FROM bookings WHERE id = $1',
        [id],
      );
      const paid = await t.db.one<{ sum: string }>(
        t.db,
        `SELECT COALESCE(sum(amount_paise), 0)::text AS sum FROM payments WHERE booking_id = $1 AND status = 'paid'`,
        [id],
      );

      // Accrual: the whole booking, on the event day.
      expect(r.money.grossBookingValuePaise).toBe(b!.amount);
      // Cash: only the advance actually taken.
      expect(r.money.capturedPaise).toBe(Number(paid!.sum));
      expect(r.money.capturedPaise).toBeLessThan(r.money.grossBookingValuePaise);
      // Recognized: the commission on a delivered booking, net of funded discounts.
      expect(r.money.commissionEarnedPaise).toBe(b!.commission);
      expect(r.money.recognisedIncomePaise).toBe(b!.commission + r.money.featuredPaise - r.money.couponDiscountPaise);
      // And the three are labelled, so a reader does not have to guess which is which.
      expect(r.basis.grossBookingValuePaise).toBe('event-day');
      expect(r.basis.capturedPaise).toBe('cash');
    });

    /**
     * The distinction that matters most, and the one a single-basis dashboard gets wrong: a
     * confirmed booking that has not happened yet is a forecast, not income.
     */
    it('does not recognize income on a booking that has not happened', async () => {
      const id = await pastBooking();
      const r = (await as(finance).get('/v1/admin/revenue').expect(200)).body;
      const b = await t.db.one<{ commission: number }>(t.db, 'SELECT commission_paise AS commission FROM bookings WHERE id = $1', [id]);

      expect(r.money.commissionEarnedPaise).toBe(0);
      expect(r.money.commissionExpectedPaise).toBe(b!.commission);
      expect(r.money.recognisedIncomePaise).toBe(0);
    });

    it('a refund reduces collected revenue on the day it was sent, not the day of the event', async () => {
      const id = await pastBooking();
      const before = (await as(finance).get('/v1/admin/revenue').expect(200)).body.money;
      await as(finance).post(`/v1/admin/bookings/${id}/refund`, { amountPaise: 100_000, reason: 'Vendor could not make it' }).expect(200);
      await t.db.query(`UPDATE refunds SET status = 'sent', sent_at = now() WHERE booking_id = $1`, [id]);

      const after = (await as(finance).get('/v1/admin/revenue').expect(200)).body.money;
      expect(after.refundsPaise).toBe(before.refundsPaise + 100_000);
      expect(after.netCollectedPaise).toBe(after.capturedPaise - after.refundsPaise);
      // The booking itself is untouched on the accrual side.
      expect(after.grossBookingValuePaise).toBe(before.grossBookingValuePaise);
    });

    it('breaks revenue down by category and by the event city, and the parts add up', async () => {
      await pastBooking();
      const r = (await as(finance).get('/v1/admin/revenue').expect(200)).body;

      const catTotal = r.byCategory.reduce((s: number, c: { grossPaise: number }) => s + c.grossPaise, 0);
      const cityTotal = r.byCity.reduce((s: number, c: { grossPaise: number }) => s + c.grossPaise, 0);
      expect(catTotal).toBe(r.money.grossBookingValuePaise);
      expect(cityTotal).toBe(r.money.grossBookingValuePaise);
      expect(r.byCity[0]).toMatchObject({ name: 'Prayagraj' });
    });

    it('counts cancellations by who caused them, and says nothing when there is nothing to divide by', async () => {
      const mine = await pastBooking();
      await t.db.query(`UPDATE bookings SET status = 'cancelled_by_vendor', updated_at = now() WHERE id = $1`, [mine]);

      const r = (await as(finance).get('/v1/admin/revenue').expect(200)).body;
      expect(r.cancellations.byVendor).toBe(1);
      expect(r.cancellations.byCustomer).toBe(0);
      expect(r.cancellations.vendorFailureRate).toBeCloseTo(1);

      // A window with no bookings at all: a rate of 0% would be a different claim from "no data".
      const empty = (await as(finance).get('/v1/admin/revenue?from=2020-01-01&to=2020-01-31').expect(200)).body;
      expect(empty.cancellations.total).toBe(0);
      expect(empty.cancellations.vendorFailureRate).toBeNull();
    });

    it('refuses a range in the future or longer than a year', async () => {
      await as(finance).get(`/v1/admin/revenue?from=${inDays(1)}&to=${inDays(2)}`).expect(400);
      await as(finance).get('/v1/admin/revenue?from=2020-01-01&to=2026-01-01').expect(400);
    });

    it('is finance work, and is not reachable without a token', async () => {
      await as(support).get('/v1/admin/revenue').expect(403);
      await as(verifier).get('/v1/admin/revenue').expect(403);
      await t.http().get('/v1/admin/revenue').expect(401);
      await as(customerToken).get('/v1/admin/revenue').expect(401);
    });
  });

  // ============================================================ MODULE 7 — vendor performance

  describe('vendor performance', () => {
    it('does not score a new vendor on two bookings', async () => {
      const id = await pastBooking();
      await t.db.query(`UPDATE bookings SET status = 'cancelled_by_vendor', updated_at = now() WHERE id = $1`, [id]);
      await pastBooking();

      const v = (await as(support).get('/v1/admin/performance').expect(200)).body.items.find((x: { id: string }) => x.id === vendorId);
      // Two bookings, one cancelled. That is not a 50% cancellation rate; it is two bookings.
      expect(v.cancellationRate.value).toBeNull();
      expect(v.cancellationRate.enough).toBe(false);
      expect(v.cancellationRate.min).toBe(MIN_SAMPLE.cancellationRate);
      expect(v.rating.value).toBeNull();
      expect(v.onTimeRate.value).toBeNull();
      // The raw counts are still there — they are facts, unlike the rate.
      expect(v.bookings).toBe(2);
      expect(v.cancelledByVendor).toBe(1);
    });

    it('states a rate once there are enough observations, and the arithmetic matches the rows', async () => {
      // Six decided bookings, two of which the vendor cancelled.
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) ids.push(await pastBooking());
      for (const id of ids.slice(0, 2)) {
        await t.db.query(`UPDATE bookings SET status = 'cancelled_by_vendor', updated_at = now() WHERE id = $1`, [id]);
      }

      const v = (await as(support).get('/v1/admin/performance').expect(200)).body.items.find((x: { id: string }) => x.id === vendorId);
      expect(v.cancellationRate.enough).toBe(true);
      expect(v.cancellationRate.sample).toBe(6);
      expect(v.cancellationRate.value).toBeCloseTo(2 / 6);
    });

    it('a vendor with no bookings in the window gets blanks, not zeros', async () => {
      const r = (await as(support).get(`/v1/admin/performance/${vendorId}?from=2020-01-01&to=2020-01-31`).expect(200)).body;
      expect(r.bookings).toBe(0);
      expect(r.note).toMatch(/No bookings/);
    });

    it('the detail page and the list agree, because they are the same code', async () => {
      for (let i = 0; i < 6; i++) await pastBooking();
      const list = (await as(support).get('/v1/admin/performance').expect(200)).body.items.find((x: { id: string }) => x.id === vendorId);
      const one = (await as(support).get(`/v1/admin/performance/${vendorId}`).expect(200)).body;
      expect(one.bookings).toBe(list.bookings);
      expect(one.acceptanceRate).toEqual(list.acceptanceRate);
    });

    it('is support and finance work only', async () => {
      await as(verifier).get('/v1/admin/performance').expect(403);
      await t.http().get('/v1/admin/performance').expect(401);
      await as(vendorToken).get('/v1/admin/performance').expect(401);
    });
  });

  // ============================================================ MODULE 3 — cities

  describe('city management', () => {
    it('shows what a city holds before anybody decides to close it', async () => {
      await booking();
      const r = (await as(superAdmin).get(`/v1/admin/cities/${cityId}`).expect(200)).body;
      expect(r.counts.liveVendors).toBeGreaterThanOrEqual(1);
      expect(r.counts.upcoming).toBeGreaterThanOrEqual(1);
      // No coverage rows yet, so the city is open for everything.
      expect(r.restricted).toBe(false);
      expect(r.coverage.every((c: { covered: boolean }) => c.covered)).toBe(true);
    });

    it('sets service coverage, and an empty list means no restriction rather than none allowed', async () => {
      const set = (await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [djCategory] }).expect(200)).body;
      expect(set).toMatchObject({ restricted: true, categoryIds: [djCategory] });

      const r = (await as(superAdmin).get(`/v1/admin/cities/${cityId}`).expect(200)).body;
      expect(r.restricted).toBe(true);
      expect(r.coverage.find((c: { id: number }) => c.id === djCategory).covered).toBe(true);
      expect(r.coverage.filter((c: { covered: boolean }) => c.covered)).toHaveLength(1);

      const cleared = (await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [] }).expect(200)).body;
      expect(cleared.restricted).toBe(false);
      expect((await as(superAdmin).get(`/v1/admin/cities/${cityId}`).expect(200)).body.restricted).toBe(false);
    });

    it('refuses coverage for a category that does not exist', async () => {
      await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [999_999] }).expect(400);
    });

    /**
     * Coverage was configured, stored and audited for a month before anything read it back, which
     * is the failure mode worth a test of its own: an admin who had closed a category would
     * reasonably believe a vendor could no longer register for it, and they could. These four say
     * what the rows actually do now.
     */
    describe('and what the coverage rows actually do', () => {
      const tentCategory = async () => (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'tent'`)).id as number;
      const newPartner = async (phone = '9877777777') => (await t.login(phone, 'partner')).body.accessToken as string;

      it('refuses a vendor registering for a category the city is not open for', async () => {
        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [djCategory] }).expect(200);

        const err = (await as(await newPartner()).post('/v1/partner/vendor', {
          businessName: 'Sharma Tent House', categoryId: await tentCategory(), cityId, area: 'Civil Lines',
        }).expect(409)).body.error;
        expect(err.code).toBe('CATEGORY_NOT_IN_CITY');
        // Named for a vendor, who has never heard the word "coverage".
        expect(err.message).toMatch(/Prayagraj/);
      });

      it('lets them register for one it is open for', async () => {
        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [djCategory] }).expect(200);
        await as(await newPartner()).post('/v1/partner/vendor', {
          businessName: 'Another DJ', categoryId: djCategory, cityId, area: 'Civil Lines',
        }).expect(201);
      });

      /**
       * The convention the whole feature rests on. A city nobody has configured is open for
       * everything, which is why enforcement could be added a month late without narrowing a
       * single existing deployment by accident.
       */
      it('lets a vendor register for anything in a city with no coverage rows', async () => {
        await as(await newPartner()).post('/v1/partner/vendor', {
          businessName: 'Sharma Tent House', categoryId: await tentCategory(), cityId, area: 'Civil Lines',
        }).expect(201);
      });

      /**
       * A coverage change is a decision about new business. Evicting vendors who joined before it
       * — hiding them, cancelling their bookings, refusing their edits — would be a far larger act
       * than the admin pressing the button meant, so an existing vendor may still edit their own
       * address in a category that has since been closed.
       */
      it('does not evict a vendor who was already registered when it was closed', async () => {
        const tent = await tentCategory();
        // The city closes to DJs. Raj DJ registered before that and is already approved.
        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [tent] }).expect(200);

        await as(vendorToken).patch('/v1/partner/vendor', { address: '14 Civil Lines, Prayagraj' }).expect(200);
        expect((await as(vendorToken).get('/v1/partner/vendor').expect(200)).body.address).toBe('14 Civil Lines, Prayagraj');
      });

      it('still refuses a vendor moving into the closed category', async () => {
        const tent = await tentCategory();
        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [tent] }).expect(200);

        // Registers in the open category, then tries to switch to the closed one while still a draft
        // (an approved vendor is stopped earlier, by CATEGORY_LOCKED).
        const other = await newPartner();
        await as(other).post('/v1/partner/vendor', { businessName: 'Sharma Tent House', categoryId: tent, cityId, area: 'Civil Lines' }).expect(201);
        expect((await as(other).patch('/v1/partner/vendor', { categoryId: djCategory }).expect(409)).body.error.code)
          .toBe('CATEGORY_NOT_IN_CITY');
      });

      it('offers the apps only the categories the city is open for', async () => {
        const all = (await t.http().get('/v1/categories').expect(200)).body.items.length;
        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [djCategory] }).expect(200);

        // Without a city the answer is what it has always been: every active category.
        expect((await t.http().get('/v1/categories').expect(200)).body.items).toHaveLength(all);
        const forCity = (await t.http().get(`/v1/categories?cityId=${cityId}`).expect(200)).body.items;
        expect(forCity.map((c: { id: number }) => c.id)).toEqual([djCategory]);

        await as(superAdmin).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [] }).expect(200);
        expect((await t.http().get(`/v1/categories?cityId=${cityId}`).expect(200)).body.items).toHaveLength(all);
      });
    });

    it('lists the vendors and the bookings a city holds', async () => {
      await booking();
      const vendors = (await as(superAdmin).get(`/v1/admin/cities/${cityId}/vendors`).expect(200)).body;
      const bookings = (await as(superAdmin).get(`/v1/admin/cities/${cityId}/bookings`).expect(200)).body;
      expect(vendors.items.map((v: { id: string }) => v.id)).toContain(vendorId);
      expect(bookings.items).toHaveLength(1);
      expect(bookings.items[0]).toMatchObject({ vendorName: 'Raj DJ' });
    });

    /** Safe archival: a city with history is deactivated, never deleted. */
    it('refuses to delete a city that records point at, and names what is in the way', async () => {
      await booking();
      const r = await as(superAdmin).delete(`/v1/admin/cities/${cityId}`).expect(409);
      expect(r.body.error.code).toBe('CITY_IN_USE');
      expect(r.body.error.message).toMatch(/Deactivate it instead/);
      expect(r.body.error.references.vendors).toBeGreaterThanOrEqual(1);
      // And the city is still there, intact.
      expect((await as(superAdmin).get(`/v1/admin/cities/${cityId}`).expect(200)).body.id).toBe(cityId);
    });

    it('deletes a city nothing points at', async () => {
      const fresh = (await as(superAdmin).post('/v1/admin/cities', { name: 'Chitrakoot', nameHi: 'चित्रकूट', state: 'UP' }).expect(201)).body;
      await as(superAdmin).put(`/v1/admin/cities/${fresh.id}/categories`, { categoryIds: [djCategory] }).expect(200);
      await as(superAdmin).delete(`/v1/admin/cities/${fresh.id}`).expect(200);
      await as(superAdmin).get(`/v1/admin/cities/${fresh.id}`).expect(404);
    });

    it('still refuses to close the last open city', async () => {
      await t.db.query(`UPDATE cities SET is_active = false WHERE id <> $1`, [cityId]);
      await as(superAdmin).patch(`/v1/admin/cities/${cityId}`, { isActive: false }).expect(409);
    });

    it("is a super admin's work", async () => {
      await as(support).get(`/v1/admin/cities/${cityId}`).expect(403);
      await as(finance).put(`/v1/admin/cities/${cityId}/categories`, { categoryIds: [] }).expect(403);
      await as(support).delete(`/v1/admin/cities/${cityId}`).expect(403);
      await t.http().get(`/v1/admin/cities/${cityId}`).expect(401);
    });
  });

  // ============================================================ MODULE 4 — categories

  describe('category management', () => {
    const sub = (body: object = {}) =>
      as(superAdmin).post('/v1/admin/categories', {
        nameEn: 'Sangeet DJ', nameHi: 'संगीत डीजे', icon: 'dj', defaultUnit: 'per_event', parentId: djCategory, ...body,
      });

    it('creates a subcategory that inherits how its parent is booked', async () => {
      const parent = (await as(superAdmin).get('/v1/admin/categories').expect(200)).body.items.find((c: { id: number }) => c.id === djCategory);
      const child = (await sub().expect(201)).body;
      expect(child.parentId).toBe(djCategory);
      expect(child.bookingType).toBe(parent.bookingType);
      expect(child.template).toEqual(parent.template);
    });

    it('refuses a subcategory of a subcategory', async () => {
      const child = (await sub().expect(201)).body;
      await as(superAdmin)
        .post('/v1/admin/categories', { nameEn: 'Deeper', nameHi: 'गहरा', icon: 'dj', defaultUnit: 'per_event', parentId: child.id })
        .expect(400);
    });

    it('refuses to let a subcategory set its own booking rules', async () => {
      const child = (await sub().expect(201)).body;
      const r = await as(superAdmin).patch(`/v1/admin/categories/${child.id}`, { bookingType: 'rental' }).expect(400);
      expect(r.body.error.code).toBe('CATEGORY_INHERITS');
    });

    /**
     * The rule that keeps existing vendors valid. Moving a category that vendors already sell
     * under beneath a parent booked a different way would retroactively change the rules their
     * services were built on.
     */
    it('refuses to re-parent a category whose vendors are booked a different way', async () => {
      // A parent booked a different way from the DJ category the vendor already sells under.
      const other = (await as(superAdmin)
        .post('/v1/admin/categories', { nameEn: 'Furniture Hire', nameHi: 'फर्नीचर', icon: 'tent', defaultUnit: 'per_event' })
        .expect(201)).body;
      await as(superAdmin).patch(`/v1/admin/categories/${other.id}`, { bookingType: 'rental' }).expect(200);

      const r = await as(superAdmin).patch(`/v1/admin/categories/${djCategory}`, { parentId: other.id }).expect(409);
      expect(r.body.error.code).toBe('CATEGORY_WOULD_REPRICE');
      // The vendor's category, and how their services are booked, are untouched.
      const v = await t.db.one<{ category_id: number }>(t.db, 'SELECT category_id FROM vendors WHERE id = $1', [vendorId]);
      expect(v!.category_id).toBe(djCategory);
      const c = await t.db.one<{ parent_id: number | null }>(t.db, 'SELECT parent_id FROM categories WHERE id = $1', [djCategory]);
      expect(c!.parent_id).toBeNull();
    });

    it('refuses to hide a parent while its subcategories are still live', async () => {
      const child = (await sub().expect(201)).body;
      const r = await as(superAdmin).patch(`/v1/admin/categories/${djCategory}`, { isActive: false }).expect(409);
      expect(r.body.error.code).toBe('CATEGORY_HAS_LIVE_CHILDREN');

      await as(superAdmin).patch(`/v1/admin/categories/${child.id}`, { isActive: false }).expect(200);
      await as(superAdmin).patch(`/v1/admin/categories/${djCategory}`, { isActive: false }).expect(200);
    });

    it('stores an image, and refuses one that is not https', async () => {
      const child = (await sub({ imageUrl: 'https://cdn.example.com/sangeet.jpg' }).expect(201)).body;
      expect(child.imageUrl).toBe('https://cdn.example.com/sangeet.jpg');
      await as(superAdmin).patch(`/v1/admin/categories/${child.id}`, { imageUrl: 'http://cdn.example.com/x.jpg' }).expect(400);
    });

    it('existing categories are untouched by any of this', async () => {
      const items = (await as(superAdmin).get('/v1/admin/categories').expect(200)).body.items;
      // Everything that was here before Phase H is still top-level, which is what the apps show.
      expect(items.filter((c: { parentId: number | null }) => c.parentId === null).length).toBe(items.length);
      expect(items.every((c: { subcategories: number }) => c.subcategories === 0)).toBe(true);
    });

    it('refuses to delete a category vendors sell under, and deletes one nobody uses', async () => {
      const r = await as(superAdmin).delete(`/v1/admin/categories/${djCategory}`).expect(409);
      expect(r.body.error.code).toBe('CATEGORY_IN_USE');
      expect(r.body.error.references.vendors).toBeGreaterThanOrEqual(1);

      // A subcategory nobody sells under yet can go.
      const child = (await sub().expect(201)).body;
      // …but not while the parent still points at it from the other direction.
      expect((await as(superAdmin).delete(`/v1/admin/categories/${djCategory}`).expect(409)).body.error.references.subcategories).toBe(1);
      await as(superAdmin).delete(`/v1/admin/categories/${child.id}`).expect(200);
      await as(superAdmin).delete(`/v1/admin/categories/${child.id}`).expect(404);
    });
  });

  // ============================================================ MODULE 5 — broadcasts

  describe('broadcast notifications', () => {
    const draft = (body: object = {}) =>
      as(superAdmin).post('/v1/admin/broadcasts', {
        titleEn: 'New in Prayagraj', titleHi: 'प्रयागराज में नया',
        bodyEn: 'Catering vendors are now live.', bodyHi: 'कैटरिंग वेंडर अब उपलब्ध हैं।',
        audience: 'customers', ...body,
      });

    it('previews the real audience, in both languages, before anything is sent', async () => {
      const b = (await draft().expect(201)).body;
      const p = (await as(superAdmin).get(`/v1/admin/broadcasts/${b.id}/preview`).expect(200)).body;

      expect(p.counts.reaches).toBeGreaterThanOrEqual(1);
      expect(p.counts.alreadySent).toBe(0);
      expect(p.messages.en.title).toBe('New in Prayagraj');
      expect(p.messages.hi.body).toBe('कैटरिंग वेंडर अब उपलब्ध हैं।');
      expect(p.counts.hindi + p.counts.english).toBe(p.counts.reaches);
    });

    it("sends one notification each, in the recipient's own language", async () => {
      await t.db.query(`UPDATE users SET language = 'hi' WHERE id = $1`, [customerId]);
      const b = (await draft().expect(201)).body;
      const sent = (await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200)).body;

      expect(sent.status).toBe('sent');
      expect(sent.recipients).toBeGreaterThanOrEqual(1);
      const note = await t.db.one<{ title: string; body: string; kind: string }>(
        t.db,
        `SELECT title, body, kind FROM notifications WHERE user_id = $1 AND kind = 'announcement'`,
        [customerId],
      );
      expect(note).toMatchObject({ kind: 'announcement', title: 'प्रयागराज में नया' });
    });

    /**
     * A draft could carry a time and the row said `scheduled`, and for a month nothing looked at
     * it — the date was a note to the admin rather than a schedule, and a person still pressed
     * send. These say what the clock now does on its own.
     */
    describe('scheduled for later', () => {
      const broadcasts = () => t.app.get(BroadcastsService);
      const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
      const statusOf = async (id: string) =>
        (await t.db.one<{ status: string }>(t.db, 'SELECT status FROM broadcasts WHERE id = $1', [id]))!.status;
      const announcementsFor = async (userId: string) =>
        (await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'announcement'`, [userId]))!.n;

      it('goes out by itself once its time has come', async () => {
        const b = (await draft({ scheduledAt: minutesFromNow(-5) }).expect(201)).body;
        expect(b.status).toBe('scheduled');

        expect(await broadcasts().dispatchDue()).toBe(1);

        expect(await statusOf(b.id)).toBe('sent');
        expect(await announcementsFor(customerId)).toBe(1);
      });

      it('is left alone until then', async () => {
        const b = (await draft({ scheduledAt: minutesFromNow(60) }).expect(201)).body;
        expect(await broadcasts().dispatchDue()).toBe(0);
        expect(await statusOf(b.id)).toBe('scheduled');
        expect(await announcementsFor(customerId)).toBe(0);
      });

      /** Two servers sweeping, or one sweeping twice: still one announcement per person. */
      it('is not announced twice however often the sweep runs', async () => {
        const b = (await draft({ scheduledAt: minutesFromNow(-5) }).expect(201)).body;
        await broadcasts().dispatchDue();
        expect(await broadcasts().dispatchDue()).toBe(0);

        expect(await statusOf(b.id)).toBe('sent');
        expect(await announcementsFor(customerId)).toBe(1);
      });

      /**
       * The one that matters after an outage: a server that was down over the weekend must not
       * wake up and announce that a sale ends today.
       */
      it('is cancelled rather than sent when it is more than a day late', async () => {
        const b = (await draft({ scheduledAt: minutesFromNow(-5) }).expect(201)).body;
        await t.db.query(`UPDATE broadcasts SET scheduled_at = now() - interval '30 hours' WHERE id = $1`, [b.id]);

        expect(await broadcasts().dispatchDue()).toBe(0);
        expect(await statusOf(b.id)).toBe('cancelled');
        expect(await announcementsFor(customerId)).toBe(0);
        // And the record says who it belonged to and why it never went.
        const audit = await t.db.one<{ action: string; after: { reason?: string } }>(
          t.db, `SELECT action, after FROM admin_audit_log WHERE target_id = $1 ORDER BY id DESC LIMIT 1`, [b.id],
        );
        expect(audit!.action).toBe('broadcast.cancel');
        expect(audit!.after.reason).toMatch(/more than a day/);
      });

      /**
       * The campaign cap is about the recipient's attention, so a scheduled announcement that
       * would breach it waits for a slot instead of being thrown away.
       */
      it('waits for a slot rather than being dropped when the day is already full', async () => {
        for (let i = 0; i < MAX_SENDS_PER_DAY; i += 1) {
          const filler = (await draft({ titleEn: `Filler ${i}`, titleHi: `भराई ${i}` }).expect(201)).body;
          await as(superAdmin).post(`/v1/admin/broadcasts/${filler.id}/send`).expect(200);
          await t.db.query(`UPDATE broadcasts SET sent_at = sent_at - interval '20 minutes' WHERE id = $1`, [filler.id]);
        }
        const late = (await draft({ titleEn: 'One too many', titleHi: 'एक ज़्यादा' }).expect(201)).body;
        await t.db.query(`UPDATE broadcasts SET status = 'scheduled', scheduled_at = now() - interval '1 minute' WHERE id = $1`, [late.id]);

        expect(await broadcasts().dispatchDue()).toBe(0);
        // Still queued, not cancelled and not sent: the next sweep after the cap clears will take it.
        expect(await statusOf(late.id)).toBe('scheduled');

        await t.db.query(`UPDATE broadcasts SET sent_at = sent_at - interval '2 days' WHERE status = 'sent'`);
        expect(await broadcasts().dispatchDue()).toBe(1);
        expect(await statusOf(late.id)).toBe('sent');
      });

      /** The dispatcher is reached by the sweep, which is the only scheduler this app has. */
      it('is dispatched by the sweep itself, not only by calling the service', async () => {
        const b = (await draft({ scheduledAt: minutesFromNow(-5) }).expect(201)).body;
        const result = await t.app.get(BookingsService).sweep();
        expect(result.announced).toBe(1);
        expect(await statusOf(b.id)).toBe('sent');
      });
    });

    it('sending twice does not announce twice', async () => {
      const b = (await draft().expect(201)).body;
      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);
      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(409);

      const n = await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'announcement'`,
        [customerId],
      );
      expect(n!.n).toBe(1);
    });

    it("respects the recipient's own switch, and still delivers their bookings", async () => {
      await as(customerToken).patch('/v1/me/notification-preferences', { announcements: false }).expect(200);
      expect((await as(customerToken).get('/v1/me/notification-preferences').expect(200)).body.announcements).toBe(false);

      const b = (await draft().expect(201)).body;
      const p = (await as(superAdmin).get(`/v1/admin/broadcasts/${b.id}/preview`).expect(200)).body;
      expect(p.counts.optedOut).toBeGreaterThanOrEqual(1);

      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);
      const announcements = await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind = 'announcement'`,
        [customerId],
      );
      expect(announcements!.n).toBe(0);

      // The service they signed up for still reaches them.
      await booking();
      const transactional = await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND kind <> 'announcement'`,
        [customerId],
      );
      expect(transactional!.n).toBeGreaterThan(0);
    });

    it('targets vendors by city and category', async () => {
      const b = (await draft({ audience: 'vendors', cityIds: [cityId], categoryIds: [djCategory] }).expect(201)).body;
      const p = (await as(superAdmin).get(`/v1/admin/broadcasts/${b.id}/preview`).expect(200)).body;
      expect(p.counts.reaches).toBe(1);

      // A category the vendor does not sell in reaches nobody — and is still a valid campaign.
      const decor = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'decor'`)).id;
      const miss = (await draft({ audience: 'vendors', cityIds: [cityId], categoryIds: [decor] }).expect(201)).body;
      expect((await as(superAdmin).get(`/v1/admin/broadcasts/${miss.id}/preview`).expect(200)).body.counts.reaches).toBe(0);
      // A category that does not exist is refused outright.
      expect((await draft({ audience: 'vendors', categoryIds: [999_999] })).status).toBe(400);
    });

    it('rate-limits campaigns', async () => {
      for (let i = 0; i < MAX_SENDS_PER_DAY; i++) {
        const b = (await draft({ titleEn: `Notice ${i}`, titleHi: `सूचना ${i}` }).expect(201)).body;
        await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);
        // Clear the minimum gap, which is a separate limit with a separate reason.
        await t.db.query(`UPDATE broadcasts SET sent_at = sent_at - interval '20 minutes' WHERE id = $1`, [b.id]);
      }
      const extra = (await draft({ titleEn: 'One more', titleHi: 'एक और' }).expect(201)).body;
      const r = await as(superAdmin).post(`/v1/admin/broadcasts/${extra.id}/send`).expect(429);
      expect(r.body.error.code).toBe('BROADCAST_RATE_LIMIT');
    });

    it('refuses two announcements within minutes of each other', async () => {
      const first = (await draft().expect(201)).body;
      await as(superAdmin).post(`/v1/admin/broadcasts/${first.id}/send`).expect(200);
      const second = (await draft({ titleEn: 'Again', titleHi: 'फिर' }).expect(201)).body;
      const r = await as(superAdmin).post(`/v1/admin/broadcasts/${second.id}/send`).expect(429);
      expect(r.body.error.code).toBe('BROADCAST_TOO_SOON');
    });

    it('validates what a message may contain', () => {
      expect(checkContent('  Hello  ', 'bodyEn')).toBe('Hello');
      expect(checkContent('Zero\u200bwidth', 'bodyEn')).toBe('Zerowidth');
      expect(() => checkContent('See https://a.com and https://b.com', 'bodyEn')).toThrow(/at most one link/);
      expect(() => checkContent('See http://a.com', 'bodyEn')).toThrow(/https/);
      expect(() => checkContent('   ', 'bodyEn')).toThrow();
    });

    it('cannot be edited or cancelled once it has gone out', async () => {
      const b = (await draft().expect(201)).body;
      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);
      await as(superAdmin).patch(`/v1/admin/broadcasts/${b.id}`, { titleEn: 'Changed' }).expect(409);
      await as(superAdmin).delete(`/v1/admin/broadcasts/${b.id}`).expect(409);
    });

    it('records who it reached, and that record cannot be edited', async () => {
      const b = (await draft().expect(201)).body;
      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);

      const r = (await as(superAdmin).get(`/v1/admin/broadcasts/${b.id}/recipients`).expect(200)).body;
      expect(r.totals.total).toBeGreaterThanOrEqual(1);
      expect(r.items[0]).toMatchObject({ userId: expect.any(String) });
      await expect(t.db.query(`DELETE FROM broadcast_recipients WHERE broadcast_id = $1`, [b.id])).rejects.toThrow(/append-only/);
    });

    it("announcing is a super admin's job alone", async () => {
      await as(support).get('/v1/admin/broadcasts').expect(403);
      await as(finance).post('/v1/admin/broadcasts', { titleEn: 'x', titleHi: 'x', bodyEn: 'xxx', bodyHi: 'xxx', audience: 'customers' }).expect(403);
      await t.http().get('/v1/admin/broadcasts').expect(401);
      await as(customerToken).get('/v1/admin/broadcasts').expect(401);
    });
  });

  // ============================================================ MODULE 6 — the audit log

  describe('audit log', () => {
    it('records an admin logging in, and a failed attempt on a real account', async () => {
      await t.adminLogin('support', 'audited@eventseva.test');
      const rows = (await as(superAdmin).get('/v1/admin/audit?action=admin.login').expect(200)).body.items;
      expect(rows.some((r: { action: string; adminEmail: string }) => r.action === 'admin.login' && r.adminEmail === 'audited@eventseva.test')).toBe(true);

      await t.http().post('/v1/admin/login').send({ email: 'audited@eventseva.test', password: 'wrong-password-here', totp: '000000' }).expect(401);
      const failed = (await as(superAdmin).get('/v1/admin/audit?action=admin.login_failed').expect(200)).body.items;
      expect(failed).toHaveLength(1);
      // The password is not in the row, and neither is its length.
      expect(JSON.stringify(failed[0])).not.toContain('wrong-password-here');
      // 'credentials' rather than a field named after the secret: `redact()` drops anything whose
      // key looks like one, and a boolean called `passwordOk` was caught by exactly that rule.
      expect(failed[0].after).toMatchObject({ reason: 'credentials' });
    });

    it('carries the request id that caused it, and the same id comes back on the response', async () => {
      const res = await as(superAdmin)
        .post('/v1/admin/cities', { name: 'Kaushambi', nameHi: 'कौशाम्बी', state: 'UP' })
        .set('X-Request-Id', 'test-request-0001')
        .expect(201);
      expect(res.headers['x-request-id']).toBe('test-request-0001');

      const rows = (await as(superAdmin).get('/v1/admin/audit?requestId=test-request-0001').expect(200)).body.items;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ action: 'city.create', requestId: 'test-request-0001' });
    });

    /**
     * The point of a correlation id: one request touches several tables, and afterwards you can
     * ask what it did. Suspending a vendor writes an audit row *and* closes their open bookings,
     * which the database records in `booking_state_history` through a trigger — two different
     * tables, two different authors, one id.
     */
    it('one request id ties together everything that request did', async () => {
      // Unpaid, so suspension closes it. A confirmed booking is deliberately left standing —
      // the customer has paid and that is a refund conversation, not a cascade.
      const id = await booking({ pay: false });
      await as(verifier)
        .post(`/v1/admin/vendors/${vendorId}/suspend`, { reason: 'Under investigation' })
        .set('X-Request-Id', 'test-request-0002')
        .expect(200);

      const audit = (await as(superAdmin).get('/v1/admin/audit?requestId=test-request-0002').expect(200)).body.items;
      expect(audit.map((r: { action: string }) => r.action)).toContain('vendor.suspend');

      const history = await t.db.query(
        `SELECT booking_id FROM booking_state_history WHERE request_id = 'test-request-0002'`,
      );
      expect(history.rows.map((r: { booking_id: string }) => r.booking_id)).toContain(id);
    });

    it('cannot be rewritten or deleted, even from SQL', async () => {
      await as(superAdmin).post('/v1/admin/cities', { name: 'Mirzapur', nameHi: 'मिर्ज़ापुर', state: 'UP' }).expect(201);
      await expect(t.db.query(`UPDATE admin_audit_log SET action = 'nothing.happened' WHERE action = 'city.create'`)).rejects.toThrow(/append-only/);
      await expect(t.db.query(`DELETE FROM admin_audit_log WHERE action = 'city.create'`)).rejects.toThrow(/append-only/);
    });

    it('drops secrets out of a snapshot before it is written', () => {
      const snapshot = {
        email: 'a@b.test',
        password_hash: '$argon2id$v=19$...',
        totp_secret: 'JBSWY3DPEHPK3PXP',
        recovery_codes: ['abc', 'def'],
        nested: { api_key: 'sk_live_xyz', name: 'keep me' },
        amountPaise: 1000,
      };
      expect(redact(snapshot)).toEqual({
        email: 'a@b.test',
        password_hash: REDACTED,
        totp_secret: REDACTED,
        recovery_codes: REDACTED,
        nested: { api_key: REDACTED, name: 'keep me' },
        amountPaise: 1000,
      });
    });

    it('records every kind of administrative act the brief lists', async () => {
      const id = await booking();
      await as(superAdmin).post('/v1/admin/cities', { name: 'Ayodhya', nameHi: 'अयोध्या', state: 'UP' }).expect(201);
      // A throwaway category, not a seed one. Cities and categories survive `reset()`, so renaming
      // a seed row here left it renamed for every spec that ran afterwards — which is exactly what
      // happened, and what the two guards below now also catch.
      const scratch = (await as(superAdmin)
        .post('/v1/admin/categories', { nameEn: `Audit Probe ${Date.now()}`, nameHi: 'जाँच', icon: 'dj', defaultUnit: 'per_event' })
        .expect(201)).body;
      await as(superAdmin).patch(`/v1/admin/categories/${scratch.id}`, { nameHi: 'जाँच श्रेणी' }).expect(200);
      await as(finance).post(`/v1/admin/bookings/${id}/refund`, { amountPaise: 10_000, reason: 'Goodwill' }).expect(200);
      const b = (await as(superAdmin)
        .post('/v1/admin/broadcasts', { titleEn: 'Notice', titleHi: 'सूचना', bodyEn: 'Hello there', bodyHi: 'नमस्ते जी', audience: 'customers' })
        .expect(201)).body;
      await as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`).expect(200);

      const actions = (await as(superAdmin).get('/v1/admin/audit').expect(200)).body.items.map((r: { action: string }) => r.action);
      for (const expected of ['admin.login', 'city.create', 'category.update', 'booking.refund', 'broadcast.create', 'broadcast.send']) {
        expect(actions).toContain(expected);
      }
    });

    it("is a super admin's to read", async () => {
      await as(support).get('/v1/admin/audit').expect(403);
      await as(finance).get('/v1/admin/audit').expect(403);
      await t.http().get('/v1/admin/audit').expect(401);
    });
  });

  // ============================================================ MODULE 8 — the dashboard

  describe('admin dashboard', () => {
    it('adds the risk and city figures without exposing who is in the queue', async () => {
      await pastBooking();
      const d = (await as(support).get('/v1/admin/dashboard').expect(200)).body;
      expect(d).toMatchObject({ openRiskCases: 0, highRiskCases: 0 });
      expect(d.topCities[0]).toMatchObject({ name: 'Prayagraj' });
      // Counts only — no names, no ids of anybody under investigation.
      expect(JSON.stringify(d)).not.toContain(customerId);
    });

    /**
     * The audit log is `super` only. A live feed of the same rows on a dashboard every admin can
     * open would undo that quietly, which is the kind of leak that happens because a widget looked
     * harmless rather than because anybody decided it.
     */
    it('keeps recent administrative activity behind the same role as the audit log', async () => {
      await as(support).get('/v1/admin/dashboard').expect(200);
      await as(support).get('/v1/admin/dashboard/activity').expect(403);
      await as(finance).get('/v1/admin/dashboard/activity').expect(403);

      const r = (await as(superAdmin).get('/v1/admin/dashboard/activity').expect(200)).body;
      expect(r.items[0]).toMatchObject({ action: expect.any(String), adminEmail: expect.any(String) });
    });
  });
});
