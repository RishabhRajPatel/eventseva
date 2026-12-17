// Phase G, Module 2 — configurable commission.
//
// The brief's hardest line is "historical transactions must not change when future commission rates
// change", and almost everything here exists to hold it. A booking is taken, the rate is then moved,
// and the booking is read back: the money, and the rule that explains it, both have to be exactly
// what they were.
//
// The other half is that "which rate applied" must have **one** answer. Two overlapping rules for
// the same target would make it depend on which row the planner returned first, so the database
// refuses them — and that refusal is tested from SQL as well as over HTTP, because a guarantee that
// only the service keeps is not a guarantee.
import { todayIst } from '../src/bookings/booking.rules';
import { CommissionService } from '../src/commission/commission.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

/** ₹15,000 a booking, so 10% is ₹1,500 and the arithmetic is readable. */
const PRICE = 1_500_000;

describe('admin commission (Phase G)', () => {
  let t: TestApp;
  let cityId: number;
  let finance: string;
  let vendorToken: string;
  let vendorId: string;
  let serviceId: string;
  let djCategory: number;
  let customerToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  beforeEach(async () => {
    await t.reset();
    finance = await t.adminLogin('finance');
    djCategory = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
    vendorToken = (await t.login('9811111111', 'partner')).body.accessToken;
    vendorId = (await as(vendorToken).post('/v1/partner/vendor', { businessName: 'Raj DJ', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [vendorId]);
    serviceId = (await as(vendorToken).post('/v1/partner/services', { title: 'Wedding DJ', pricePaise: PRICE, unit: 'per_event' }).expect(201)).body.id;
    customerToken = (await t.login('9822222222')).body.accessToken;
  });

  const rule = (body: object, token = finance) => as(token).post('/v1/admin/commission/rules', body);

  /** One booking, confirmed, so its commission is the thing the rules below are argued about. */
  let eventNo = 0;
  const booking = async () => {
    const event = (await as(customerToken).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate: inDays(20 + ++eventNo), cityId,
    }).expect(201)).body;
    const id = (await as(customerToken).post('/v1/bookings', { eventId: event.id, vendorId, serviceId, slot: 'night' }).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    await as(customerToken).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    return id;
  };

  const money = async (id: string) =>
    (await t.db.one<{ commission_paise: number; commission_rule_id: string | null; amount_paise: number; advance_paise: number }>(
      t.db,
      'SELECT commission_paise, commission_rule_id, amount_paise, advance_paise FROM bookings WHERE id = $1',
      [id],
    ))!;

  // ------------------------------------------------------------ which rate wins

  describe('which rate applies', () => {
    /** With no rule at all, nothing about pricing changes: `platform_settings` still decides. */
    it('falls back to the platform setting, and says the rate came from no rule', async () => {
      const b = await money(await booking());
      expect(b.commission_paise).toBe(PRICE * 0.1);
      expect(b.commission_rule_id).toBeNull();

      const live = (await as(finance).get(`/v1/admin/commission/effective?vendorId=${vendorId}`).expect(200)).body;
      expect(live).toMatchObject({ ruleId: null, scope: 'platform', kind: 'percent', percent: 10 });
    });

    it('a platform rule replaces the setting', async () => {
      await rule({ scope: 'platform', kind: 'percent', percent: 8 }).expect(201);
      const b = await money(await booking());
      expect(b.commission_paise).toBe(PRICE * 0.08);
      expect(b.commission_rule_id).not.toBeNull();
    });

    it('a category rule beats the platform, and a vendor rule beats the category', async () => {
      await rule({ scope: 'platform', kind: 'percent', percent: 8 }).expect(201);
      await rule({ scope: 'category', categoryId: djCategory, kind: 'percent', percent: 12 }).expect(201);
      expect(await money(await booking())).toMatchObject({ commission_paise: PRICE * 0.12 });

      const mine = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 5 }).expect(201)).body;
      const b = await money(await booking());
      expect(b.commission_paise).toBe(PRICE * 0.05);
      expect(b.commission_rule_id).toBe(mine.id);
      expect((await as(finance).get(`/v1/admin/commission/effective?vendorId=${vendorId}`).expect(200)).body).toMatchObject({ scope: 'vendor', percent: 5 });
    });

    /**
     * The ceiling on a flat fee is the **advance**, not the booking.
     *
     * `publish` refuses a percentage above the advance percentage, "or the payout would be
     * negative". A fixed rate had no such check anywhere and was quietly cut down to the whole
     * booking instead — so a flat ₹50,000 rule against a ₹20,000 booking took every paisa of it
     * and the vendor was paid nothing. Commission comes out of the advance; it can never be more
     * than the advance, whichever kind of rate it is.
     */
    it('a flat fee is charged as a flat fee, and never more than the advance it comes out of', async () => {
      await rule({ scope: 'vendor', vendorId, kind: 'fixed', fixedPaise: 90_000 }).expect(201);
      expect(await money(await booking())).toMatchObject({ commission_paise: 90_000 });

      const advance = PRICE * 0.25; // the 25% this spec's settings charge
      const svc = t.app.get(CommissionService);
      const flat = (fixedPaise: number) => ({ ruleId: 'x', scope: 'vendor' as const, kind: 'fixed' as const, percent: 0, fixedPaise });

      // A fee bigger than the whole booking is cut to the advance, not to the booking.
      expect(svc.amountOn(flat(9_000_000), PRICE, advance)).toBe(advance);
      expect(svc.cappedOn(flat(9_000_000), PRICE, advance)).toBe(true);
      // One that fits is left alone, and is not reported as cut.
      expect(svc.amountOn(flat(90_000), PRICE, advance)).toBe(90_000);
      expect(svc.cappedOn(flat(90_000), PRICE, advance)).toBe(false);
      expect(svc.amountOn({ ruleId: 'x', scope: 'vendor', kind: 'percent', percent: 10, fixedPaise: 0 }, 0, 0)).toBe(0);
    });

    /** The point of the ceiling, stated as money: the vendor is never left with nothing. */
    it('leaves the vendor their payout however large the flat fee is', async () => {
      await rule({ scope: 'vendor', vendorId, kind: 'fixed', fixedPaise: 100_000_000 }).expect(201);
      const b = await money(await booking());

      expect(b.commission_paise).toBe(PRICE * 0.25);
      expect(b.commission_paise).toBeLessThan(b.amount_paise);
      // What the vendor is left with after the platform's cut, which must not be the whole job.
      expect(b.amount_paise - b.commission_paise).toBe(PRICE * 0.75);
    });

    /**
     * Phase G recorded "no scheduled or bulk commission changes". Scheduling was already there —
     * the test below this one has always proved a future rule does not apply until it starts.
     * Bulk was the missing half: moving a hundred vendors onto 8% meant a hundred requests, each
     * its own chance to stop halfway with no record of where.
     */
    it('publishes one rate across many vendors in a single act', async () => {
      const second = (await t.login('9833333333', 'partner')).body.accessToken;
      const secondId = (await as(second).post('/v1/partner/vendor', { businessName: 'Sound Works', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;

      const r = (await as(finance).post('/v1/admin/commission/rules/bulk', {
        scope: 'vendor', vendorIds: [vendorId, secondId], kind: 'percent', percent: 8,
      }).expect(201)).body;

      expect(r).toMatchObject({ publishedCount: 2, skippedCount: 0 });
      expect((await money(await booking())).commission_paise).toBe(PRICE * 0.08);
      // Each target got its own rule, resolvable on its own.
      expect((await as(finance).get(`/v1/admin/commission/effective?vendorId=${secondId}`).expect(200)).body).toMatchObject({ scope: 'vendor', percent: 8 });
    });

    /**
     * The one that decides the design. A single vendor with an overlapping rule must not refuse
     * the rollout for everybody else — and must not be skipped quietly either.
     */
    it('names the targets a rollout could not take, and moves the rest', async () => {
      const second = (await t.login('9833333333', 'partner')).body.accessToken;
      const secondId = (await as(second).post('/v1/partner/vendor', { businessName: 'Sound Works', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;
      // This one already has a rate of its own, covering the same time.
      await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 5 }).expect(201);

      const r = (await as(finance).post('/v1/admin/commission/rules/bulk', {
        scope: 'vendor', vendorIds: [vendorId, secondId], kind: 'percent', percent: 8,
      }).expect(201)).body;

      expect(r).toMatchObject({ publishedCount: 1, skippedCount: 1 });
      expect(r.skipped[0]).toMatchObject({ vendorId });
      expect(r.skipped[0].message).toBeTruthy();
      // The vendor that clashed keeps the rate it already had; the other one moved.
      expect((await money(await booking())).commission_paise).toBe(PRICE * 0.05);
      expect((await as(finance).get(`/v1/admin/commission/effective?vendorId=${secondId}`).expect(200)).body.percent).toBe(8);
    });

    it('refuses a bulk change with nothing to apply it to, or a platform scope', async () => {
      await as(finance).post('/v1/admin/commission/rules/bulk', { scope: 'vendor', vendorIds: [], kind: 'percent', percent: 8 }).expect(400);
      // There is one platform; a platform rate is not a bulk change.
      await as(finance).post('/v1/admin/commission/rules/bulk', { scope: 'platform', kind: 'percent', percent: 8 }).expect(400);
      // The same vendor twice is two answers to one question.
      await as(finance).post('/v1/admin/commission/rules/bulk', {
        scope: 'vendor', vendorIds: [vendorId, vendorId], kind: 'percent', percent: 8,
      }).expect(400);
    });

    it('is finance work, and needs a fresh 2FA code like any other publish', async () => {
      const body = { scope: 'vendor', vendorIds: [vendorId], kind: 'percent', percent: 8 };
      await as(await t.adminLogin('support')).post('/v1/admin/commission/rules/bulk', body).expect(403);
      const stale = await t.adminLogin('finance', 'stale@eventseva.test', false);
      expect((await as(stale).post('/v1/admin/commission/rules/bulk', body).expect(403)).body.error.code).toMatch(/2FA|STEP_UP/i);
    });

    it('a rule that has not started yet does not apply', async () => {
      await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 2, effectiveFrom: at(60) }).expect(201);
      expect(await money(await booking())).toMatchObject({ commission_paise: PRICE * 0.1, commission_rule_id: null });
    });
  });

  // -------------------------------------------- the rule the whole module exists for

  describe('history does not move', () => {
    /**
     * The line the brief is most explicit about. A booking is taken at 10%, the rate is then closed
     * and replaced with 20%, and the booking has to still say 10% — the money *and* the reason.
     */
    it('a rate published later never reaches a booking already taken', async () => {
      const first = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 10 }).expect(201)).body;
      const old = await booking();
      expect(await money(old)).toMatchObject({ commission_paise: PRICE * 0.1, commission_rule_id: first.id });

      // Closed now, replaced now: the new rule starts where the old one stopped, which is the only
      // way the database will accept it at all.
      await as(finance).post(`/v1/admin/commission/rules/${first.id}/close`, {}).expect(200);
      const second = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 20 }).expect(201)).body;

      // The old booking is untouched …
      expect(await money(old)).toMatchObject({ commission_paise: PRICE * 0.1, commission_rule_id: first.id });
      // … and the new one is charged the new rate.
      expect(await money(await booking())).toMatchObject({ commission_paise: PRICE * 0.2, commission_rule_id: second.id });
    });

    it('the rule a booking was charged under is still readable after it is closed', async () => {
      const r = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 7 }).expect(201)).body;
      const id = await booking();
      await as(finance).post(`/v1/admin/commission/rules/${r.id}/close`, {}).expect(200);

      const listed = (await as(finance).get('/v1/admin/commission/rules').expect(200)).body.items.find((x: { id: string }) => x.id === r.id);
      expect(listed).toMatchObject({ percent: 7, live: false, bookingsCharged: 1 });
      expect((await money(id)).commission_rule_id).toBe(r.id);
    });

    /** What the rate *was*, which is the question a support call actually asks. */
    it('answers what a vendor was charged on a day in the past', async () => {
      const r = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 15 }).expect(201)).body;
      await t.db.query(`UPDATE commission_rules SET effective_from = now() - interval '10 days' WHERE id = $1`, [r.id]);
      await as(finance).post(`/v1/admin/commission/rules/${r.id}/close`, {}).expect(200);

      const then = new Date(Date.now() - 5 * 86_400_000).toISOString();
      expect((await as(finance).get(`/v1/admin/commission/effective?vendorId=${vendorId}&at=${then}`).expect(200)).body).toMatchObject({ percent: 15, ruleId: r.id });
      // And today, with the rule closed, it is back to the platform default.
      expect((await as(finance).get(`/v1/admin/commission/effective?vendorId=${vendorId}`).expect(200)).body).toMatchObject({ ruleId: null, percent: 10 });
    });
  });

  // ------------------------------------------------------- what cannot be published

  describe('what a rate may not be', () => {
    it('two rates for the same thing may not overlap', async () => {
      await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 10 }).expect(201);
      const clash = (await rule({ scope: 'vendor', vendorId, kind: 'percent', percent: 12 }).expect(409)).body.error;
      expect(clash.code).toBe('COMMISSION_OVERLAPS');

      // A different vendor, and the same category, are different targets and are fine.
      await rule({ scope: 'category', categoryId: djCategory, kind: 'percent', percent: 12 }).expect(201);
      await rule({ scope: 'platform', kind: 'percent', percent: 9 }).expect(201);
    });

    it('closing one makes room for the next', async () => {
      const first = (await rule({ scope: 'platform', kind: 'percent', percent: 10 }).expect(201)).body;
      await as(finance).post(`/v1/admin/commission/rules/${first.id}/close`, { effectiveTo: at(10) }).expect(200);
      await rule({ scope: 'platform', kind: 'percent', percent: 11, effectiveFrom: at(10) }).expect(201);
      // And the same rule cannot be closed twice.
      expect((await as(finance).post(`/v1/admin/commission/rules/${first.id}/close`, {}).expect(409)).body.error.code).toBe('COMMISSION_CLOSED');
    });

    it('refuses a rate that starts in the past', async () => {
      const err = (await rule({ scope: 'platform', kind: 'percent', percent: 10, effectiveFrom: at(-120) }).expect(400)).body.error;
      expect(err.code).toBe('COMMISSION_BACKDATED');
    });

    /**
     * Commission comes out of the advance, so one larger than the advance would make a payout a
     * negative number. `platform_settings` already refuses that; a rule has to refuse it too, or
     * the invariant would have a door in it.
     */
    it('refuses a percent higher than the advance', async () => {
      const err = (await rule({ scope: 'platform', kind: 'percent', percent: 90 }).expect(400)).body.error;
      expect(err).toMatchObject({ code: 'COMMISSION_ABOVE_ADVANCE', advancePercent: 25 });
    });

    it('refuses a scope that does not match what it points at, and a rate with no number', async () => {
      await rule({ scope: 'category', kind: 'percent', percent: 5 }).expect(400);
      await rule({ scope: 'vendor', kind: 'percent', percent: 5 }).expect(400);
      await rule({ scope: 'vendor', vendorId: '11111111-1111-1111-1111-111111111111', kind: 'percent', percent: 5 }).expect(400);
      await rule({ scope: 'platform', kind: 'percent' }).expect(400);
      await rule({ scope: 'platform', kind: 'fixed' }).expect(400);
      await rule({ scope: 'platform', kind: 'percent', percent: -1 }).expect(400);
      await rule({ scope: 'platform', kind: 'nonsense', percent: 5 }).expect(400);
      expect((await as(finance).get('/v1/admin/commission/rules').expect(200)).body.items).toEqual([]);
    });

    it('refuses an end before the start', async () => {
      const r = (await rule({ scope: 'platform', kind: 'percent', percent: 10, effectiveFrom: at(60) }).expect(201)).body;
      await as(finance).post(`/v1/admin/commission/rules/${r.id}/close`, { effectiveTo: at(30) }).expect(400);
    });
  });

  // ------------------------------------------------------------- the database's own word

  describe('what the database refuses', () => {
    it('an overlapping rate, straight from SQL', async () => {
      const r = (await rule({ scope: 'platform', kind: 'percent', percent: 10 }).expect(201)).body;
      const adminId = (await t.db.one(t.db, `SELECT id FROM admin_users WHERE role = 'finance'`)).id;
      await expect(
        t.db.query(
          `INSERT INTO commission_rules (scope, kind, percent, effective_from, created_by) VALUES ('platform', 'percent', 12, now(), $1)`,
          [adminId],
        ),
      ).rejects.toThrow(/commission_rules_no_overlap|conflicting key/i);
      expect((await as(finance).get('/v1/admin/commission/rules').expect(200)).body.items).toHaveLength(1);
      expect(r.percent).toBe(10);
    });

    it('a percent rule carrying a fixed amount, and a scope pointing at nothing', async () => {
      const adminId = (await t.db.one(t.db, `SELECT id FROM admin_users WHERE role = 'finance'`)).id;
      const insert = (cols: string, vals: string) =>
        t.db.query(`INSERT INTO commission_rules (${cols}, effective_from, created_by) VALUES (${vals}, now(), $1)`, [adminId]);
      await expect(insert('scope, kind, percent, fixed_paise', `'platform', 'percent', 10, 5000`)).rejects.toThrow();
      await expect(insert('scope, kind, percent, category_id', `'platform', 'percent', 10, 1`)).rejects.toThrow();
      await expect(insert('scope, kind, percent', `'category', 'percent', 10`)).rejects.toThrow();
      await expect(insert('scope, kind, percent', `'platform', 'percent', 101`)).rejects.toThrow();
    });
  });

  // ------------------------------------------------------------------ who may

  describe('authorization', () => {
    it('is finance work: support and verifier are refused, finance and super are not', async () => {
      const support = await t.adminLogin('support');
      const verifier = await t.adminLogin('verifier');
      const superAdmin = await t.adminLogin('super');

      await as(support).get('/v1/admin/commission/rules').expect(403);
      await as(verifier).get('/v1/admin/commission/rules').expect(403);
      await rule({ scope: 'platform', kind: 'percent', percent: 9 }, support).expect(403);
      await as(finance).get('/v1/admin/commission/rules').expect(200);
      await rule({ scope: 'platform', kind: 'percent', percent: 9 }, superAdmin).expect(201);
    });

    it('a customer token, a partner token and no token all get nowhere', async () => {
      await as(customerToken).get('/v1/admin/commission/rules').expect(401);
      await as(vendorToken).get('/v1/admin/commission/rules').expect(401);
      await t.http().get('/v1/admin/commission/rules').expect(401);
      await t.http().post('/v1/admin/commission/rules').send({ scope: 'platform', kind: 'percent', percent: 1 }).expect(401);
    });

    /** Changing what the platform charges is a sensitive action, so a stale session cannot do it. */
    it('publishing or ending a rate needs a fresh 2FA code', async () => {
      const stale = await t.adminLogin('finance', 'stale-finance@eventseva.test', false);
      // Reading is fine …
      await as(stale).get('/v1/admin/commission/rules').expect(200);
      // … changing is not.
      const err = (await rule({ scope: 'platform', kind: 'percent', percent: 9 }, stale).expect(403)).body.error;
      expect(err.code).toMatch(/2FA|STEP_UP/i);

      const r = (await rule({ scope: 'platform', kind: 'percent', percent: 9 }).expect(201)).body;
      await as(stale).post(`/v1/admin/commission/rules/${r.id}/close`, {}).expect(403);
    });
  });

  // ------------------------------------------------------------------ the record

  describe('the audit trail', () => {
    it('writes who published and who ended a rate, with the numbers either side', async () => {
      const r = (await rule({ scope: 'platform', kind: 'percent', percent: 9, note: 'Diwali season' }).expect(201)).body;
      await as(finance).post(`/v1/admin/commission/rules/${r.id}/close`, {}).expect(200);

      const { rows } = await t.db.query(
        `SELECT l.action, l.after, a.email FROM admin_audit_log l JOIN admin_users a ON a.id = l.admin_id
          WHERE l.target_type = 'commission_rule' AND l.target_id = $1 ORDER BY l.id`,
        [r.id],
      );
      expect(rows.map((x) => x.action)).toEqual(['commission.create', 'commission.close']);
      expect(rows[0].email).toBe('finance@eventseva.test');
      expect(rows[0].after).toMatchObject({ percent: 9, note: 'Diwali season' });
      expect(rows[1].after.effectiveTo).toBeTruthy();
    });
  });
});
