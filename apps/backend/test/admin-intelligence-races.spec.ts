// Phase H under concurrency and under volume.
//
// The global standards ask for concurrent requests, duplicate requests and realistic volume to be
// tested where they apply. Phase H has exactly two places where two things can happen at once and
// the answer has to be the same either way, and one place where the query plan matters:
//
//   * **two admins pressing Send at the same moment.** Protected by the primary key on
//     `broadcast_recipients`, not by a check — so the test has to prove the *database* refuses it,
//     because a check would lose this race by construction.
//   * **two detector runs overlapping.** Protected by `risk_signals_once` and
//     `risk_cases_one_live_per_subject`. A second case for one subject would split an
//     investigation in two and lose half the evidence.
//   * **the dashboards over a few thousand rows.** Not a benchmark — a guard that the aggregates
//     stay aggregates. The failure this catches is the one that does not look like a failure: a
//     per-row subquery that is instant on ten bookings and unusable on ten thousand.
//
// These are separated from `admin-intelligence.spec.ts` because they seed differently and take
// longer, and mixing them would make that file slow for everybody reading it.
import { todayIst } from '../src/bookings/booking.rules';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe('admin intelligence under concurrency and volume (Phase H)', () => {
  let t: TestApp;
  let superAdmin: string;
  let support: string;
  let cityId: number;
  let djCategory: number;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.app.close());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  beforeEach(async () => {
    await t.reset();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
    djCategory = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
    superAdmin = await t.adminLogin('super');
    support = await t.adminLogin('support');
  });

  // ============================================================ concurrency

  describe('two things at once', () => {
    /** A handful of people to announce to. Inserted directly: this is about the send, not signup. */
    const seedUsers = (n: number) =>
      t.db.query(
        `INSERT INTO users (phone, name, language, city_id)
         SELECT '+9177' || lpad(g::text, 8, '0'), 'Person ' || g, CASE WHEN g % 2 = 0 THEN 'hi' ELSE 'en' END, $2
           FROM generate_series(1, $1) g`,
        [n, cityId],
      );

    const draft = () =>
      as(superAdmin).post('/v1/admin/broadcasts', {
        titleEn: 'Service update', titleHi: 'सेवा अपडेट',
        bodyEn: 'Catering vendors are now live in your city.', bodyHi: 'आपके शहर में कैटरिंग वेंडर अब उपलब्ध हैं।',
        audience: 'customers',
      });

    it('two admins pressing send at the same moment announce once, not twice', async () => {
      await seedUsers(40);
      const b = (await draft().expect(201)).body;

      // Both requests are in flight before either finishes. One wins the row lock; the other finds
      // the broadcast already sent, or inserts nothing because every recipient row already exists.
      const [a, c] = await Promise.all([
        as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`),
        as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`),
      ]);

      const statuses = [a.status, c.status].sort();
      expect(statuses[0]).toBe(200);
      // The loser is refused rather than silently succeeding: 409 (already sent) or 429 (the
      // campaign gap, if it got far enough to be measured against the winner).
      expect([409, 429]).toContain(statuses[1]);

      const perUser = await t.db.query(
        `SELECT user_id, count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id = $1 GROUP BY user_id HAVING count(*) > 1`,
        [b.id],
      );
      expect(perUser.rows).toEqual([]);

      const notes = await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM notifications WHERE kind = 'announcement' AND data->>'broadcastId' = $1`,
        [b.id],
      );
      const recipients = await t.db.one<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id = $1', [b.id]);
      // One notification per person, and the stored count is the truth rather than a guess.
      expect(notes!.n).toBe(recipients!.n);
      expect((await as(superAdmin).get(`/v1/admin/broadcasts/${b.id}`).expect(200)).body.recipients).toBe(recipients!.n);
    });

    it('five simultaneous sends still announce once each', async () => {
      await seedUsers(25);
      const b = (await draft().expect(201)).body;

      const results = await Promise.all(
        Array.from({ length: 5 }, () => as(superAdmin).post(`/v1/admin/broadcasts/${b.id}/send`)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status >= 500)).toHaveLength(0);

      const dupes = await t.db.query(
        `SELECT user_id FROM broadcast_recipients WHERE broadcast_id = $1 GROUP BY user_id HAVING count(*) > 1`,
        [b.id],
      );
      expect(dupes.rows).toEqual([]);
    });

    /**
     * Two detector runs overlapping. The window start is pinned to the hour, so both runs count the
     * same window and both try to insert the same signals; the unique index means exactly one set
     * survives and nobody's score is doubled.
     */
    it('two detector runs at once do not double a score or split an investigation', async () => {
      const vendorToken = (await t.login('9811111111', 'partner')).body.accessToken;
      const vendorId = (await as(vendorToken).post('/v1/partner/vendor', { businessName: 'Raj DJ', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;

      await t.db.query(
        `INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to, evidence)
         VALUES ('vendor', $1, 'vendor_cancellations', 25, 'high', now() - interval '30 days', now(), '{"cancellations":4}'),
                ('vendor', $1, 'inventory_manipulation', 20, 'high', now() - interval '7 days', now(), '{"corrections":12}')`,
        [vendorId],
      );

      const runs = await Promise.all(Array.from({ length: 3 }, () => as(superAdmin).post('/v1/admin/risk/scan')));
      expect(runs.every((r) => r.status === 200)).toBe(true);
      // Exactly one run reports opening the case; the others join it.
      expect(runs.map((r) => r.body.casesOpened).reduce((a, b) => a + b, 0)).toBe(1);

      const cases = await t.db.query('SELECT id, score FROM risk_cases WHERE subject_id = $1 AND closed_at IS NULL', [vendorId]);
      expect(cases.rows).toHaveLength(1);
      expect(cases.rows[0].score).toBe(45);

      // Every signal is attached to that one case, once.
      const attached = await t.db.query(
        `SELECT signal_id, count(*)::int AS n FROM risk_case_signals GROUP BY signal_id HAVING count(*) > 1`,
      );
      expect(attached.rows).toEqual([]);
      const n = await t.db.one<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM risk_case_signals WHERE case_id = $1', [cases.rows[0].id]);
      expect(n!.n).toBe(2);
    });

    it('two admins closing the same case at once produce one decision', async () => {
      const userId = (await t.db.one(t.db, `INSERT INTO users (phone, name) VALUES ('+919733333333', 'Asha') RETURNING id`)).id;
      await t.db.query(
        `INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to)
         VALUES ('user', $1, 'refund_repeat', 20, 'medium', now() - interval '30 days', now()),
                ('user', $1, 'coupon_unusual', 15, 'medium', now() - interval '30 days', now()),
                ('user', $1, 'booking_burst', 15, 'medium', now() - interval '1 day', now())`,
        [userId],
      );
      await as(superAdmin).post('/v1/admin/risk/scan').expect(200);
      const id = (await as(support).get('/v1/admin/risk/cases?live=true').expect(200)).body.items[0].id;

      const [a, b] = await Promise.all([
        as(support).post(`/v1/admin/risk/cases/${id}/clear`, { note: 'Looked: a family booking several things.' }),
        as(support).post(`/v1/admin/risk/cases/${id}/action-taken`, { note: 'Looked: referring to the payments team.' }),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);

      // One closure, one resolution, and the history records the decision that actually happened.
      const row = await t.db.one<{ status: string; resolution: string; closed_at: string }>(
        t.db,
        'SELECT status, resolution, closed_at FROM risk_cases WHERE id = $1',
        [id],
      );
      expect(['cleared', 'action_taken']).toContain(row!.status);
      expect(row!.closed_at).not.toBeNull();
      const closings = await t.db.one<{ n: number }>(
        t.db,
        `SELECT count(*)::int AS n FROM risk_case_events WHERE case_id = $1 AND event IN ('cleared', 'action_taken')`,
        [id],
      );
      expect(closings!.n).toBe(1);
    });
  });

  // ============================================================ volume

  describe('over a few thousand rows', () => {
    /**
     * Clears the bulk rows itself rather than leaving them for the next suite's `reset()`.
     *
     * This is not tidiness. `reset()` truncates with a four-second lock timeout, and a few thousand
     * bookings plus their state history, events and users is enough work that the *next* suite's
     * first truncate can lose that race — which it reports as a test timeout or a missing fixture,
     * several files away, with nothing pointing back here. Four suites failed exactly that way
     * before this existed.
     *
     * TRUNCATE rather than DELETE: it does not fire the append-only triggers, and it does not have
     * to walk three thousand rows to find them.
     */
    afterEach(async () => {
      await t.db.query('TRUNCATE bookings, events, services, vendors CASCADE');
      // The default item categories hang off `vendors`, so that CASCADE takes them too — and the
      // next suite's `createTestApp` snapshots an empty list and can never put them back. Two
      // suites failed exactly that way in the full run while passing on their own.
      await t.restoreItemCategories();
    });

    /**
     * Bookings spread over a year across several vendors, customers and cities — enough that a
     * per-row subquery would show up and an aggregate would not.
     */
    const seedVolume = async (bookings: number) => {
      // 200 customers, 20 vendors, one service each. Services are real rows because
      // `bookings.service_id` has a foreign key — inventing ids here would fail on the insert,
      // and inventing them *without* the key would be seeding data the product cannot produce.
      await t.db.query(
        `INSERT INTO users (phone, name, city_id)
         SELECT '+9178' || lpad(g::text, 8, '0'), 'Customer ' || g, $1 FROM generate_series(1, 200) g`,
        [cityId],
      );
      await t.db.query(
        `INSERT INTO users (phone, name, city_id)
         SELECT '+9179' || lpad(g::text, 8, '0'), 'Vendor user ' || g, $1 FROM generate_series(1, 20) g`,
        [cityId],
      );
      await t.db.query(
        `INSERT INTO vendors (user_id, business_name, category_id, city_id, status, approved_at)
         SELECT u.id, 'Vendor ' || row_number() OVER (ORDER BY u.id), $1, $2, 'approved', now()
           FROM users u WHERE u.phone LIKE '+9179%'`,
        [djCategory, cityId],
      );
      await t.db.query(
        `INSERT INTO services (vendor_id, title, price_paise, unit)
         SELECT v.id, 'Wedding DJ', 500000, 'per_event' FROM vendors v`,
      );

      // Events spread over the last 300 days, round-robin across the customers.
      await t.db.query(
        `INSERT INTO events (customer_id, title, event_type, event_date, city_id)
         SELECT c.id, 'Shaadi', 'wedding', current_date - (g % 300), $2
           FROM generate_series(1, $1) g
           JOIN LATERAL (
             SELECT id FROM users WHERE phone LIKE '+9178%' ORDER BY id OFFSET (g % 200) LIMIT 1
           ) c ON true`,
        [bookings, cityId],
      );

      // Round-robin across the vendors too, so the scorecard has twenty rows to work out rather
      // than one. row_number() over the events gives each booking a stable position to divide by.
      //
      // Inserted as pending_vendor and then walked forward, because the state machine refuses
      // anything else: `booking_state_moves` has no transition into `confirmed` from nothing, and a
      // trigger enforces it. The first version of this seed tried to insert `completed` directly and
      // was told "booking … cannot move from new to confirmed" — the product defending itself,
      // correctly. Seeding around it would mean testing the dashboards on rows the product cannot
      // produce, which is testing them on nothing.
      await t.db.query(
        `WITH numbered AS (
           SELECT e.id, e.customer_id, e.event_date, row_number() OVER (ORDER BY e.id) AS n FROM events e
         ), sellers AS (
           SELECT v.id AS vendor_id, s.id AS service_id, row_number() OVER (ORDER BY v.id) - 1 AS slot,
                  count(*) OVER () AS total
             FROM vendors v JOIN services s ON s.vendor_id = v.id
         )
         INSERT INTO bookings (event_id, customer_id, vendor_id, service_id, day, amount_paise, advance_paise,
                               commission_paise, status, state, respond_by, booking_type)
         SELECT nu.id, nu.customer_id, se.vendor_id, se.service_id, nu.event_date,
                500000 + nu.n * 13, 125000, 50000,
                'requested'::booking_status, 'pending_vendor'::booking_state,
                now() + interval '1 day', 'slot'
           FROM numbered nu
           JOIN sellers se ON se.slot = nu.n % se.total`,
      );

      // Four statements rather than four thousand, and every move a legal one.
      await t.db.query(
        `UPDATE bookings SET state = 'awaiting_payment', status = 'accepted' WHERE state = 'pending_vendor'`,
      );
      await t.db.query(
        `UPDATE bookings SET state = 'confirmed', status = 'confirmed' WHERE state = 'awaiting_payment'`,
      );
      // A third finish and a quarter of what is left is cancelled by the vendor, so the scorecard
      // has both a completion rate and a cancellation rate to work out.
      await t.db.query(
        `UPDATE bookings SET state = 'completed', status = 'completed'
          WHERE id IN (SELECT id FROM bookings WHERE state = 'confirmed' ORDER BY id LIMIT $1)`,
        [Math.floor(bookings / 3)],
      );
      await t.db.query(
        `UPDATE bookings SET state = 'cancelled', status = 'cancelled_by_vendor'
          WHERE id IN (SELECT id FROM bookings WHERE state = 'confirmed' ORDER BY id LIMIT $1)`,
        [Math.floor(bookings / 4)],
      );
    };

    it('the revenue dashboard stays an aggregate', async () => {
      await seedVolume(3000);
      const rows = await t.db.one<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM bookings');
      expect(rows!.n).toBeGreaterThan(2000);

      const finance = await t.adminLogin('finance');
      const started = Date.now();
      const r = await as(finance).get('/v1/admin/revenue?from=' + inDays(-300) + '&to=' + inDays(0)).expect(200);
      const ms = Date.now() - started;

      // Not a benchmark: a guard. A per-row subquery over three thousand bookings would be seconds,
      // not hundreds of milliseconds, and would get slower every month.
      expect(ms).toBeLessThan(5_000);
      expect(r.body.money.grossBookingValuePaise).toBeGreaterThan(0);
      // The parts still add up at this size, which is the arithmetic the small test proves and the
      // large one makes meaningful.
      const byCat = r.body.byCategory.reduce((s: number, c: { grossPaise: number }) => s + c.grossPaise, 0);
      expect(byCat).toBe(r.body.money.grossBookingValuePaise);
    });

    it('the vendor scorecard pages rather than scanning', async () => {
      await seedVolume(3000);
      const started = Date.now();
      const r = await as(support).get('/v1/admin/performance?from=' + inDays(-300) + '&to=' + inDays(0)).expect(200);
      const ms = Date.now() - started;

      expect(ms).toBeLessThan(5_000);
      // A page, not everything: 20 vendors exist and the page size is 25, so this is about the
      // shape of the response rather than the count.
      expect(r.body.items.length).toBeLessThanOrEqual(25);
      expect(r.body.items[0].bookings).toBeGreaterThan(0);
    });

    it('the suspicious-activity list pages rather than returning everything', async () => {
      const userId = (await t.db.one(t.db, `INSERT INTO users (phone, name) VALUES ('+919744444444', 'Volume') RETURNING id`)).id;
      await t.db.query(
        `INSERT INTO users (phone, name) SELECT '+9175' || lpad(g::text, 8, '0'), 'Risky ' || g FROM generate_series(1, 60) g`,
      );
      await t.db.query(
        `INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to)
         SELECT 'user', u.id, 'booking_burst', 15, 'medium', now() - interval '1 day', now()
           FROM users u WHERE u.phone LIKE '+9175%' OR u.id = $1`,
        [userId],
      );

      const first = (await as(support).get('/v1/admin/risk/subjects').expect(200)).body;
      expect(first.items.length).toBe(25);
      expect(first.hasMore).toBe(true);
      const second = (await as(support).get('/v1/admin/risk/subjects?page=2').expect(200)).body;
      expect(second.items.length).toBe(25);
      // No subject appears on two pages.
      const ids = [...first.items, ...second.items].map((s: { subjectId: string }) => s.subjectId);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });
});
