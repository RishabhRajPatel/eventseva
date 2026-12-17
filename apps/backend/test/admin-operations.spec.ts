// Phase G — admin business operations: KYC, disputes, refunds and coupons.
//
// (Commission has a spec of its own, `admin-commission.spec.ts`, because almost all of it is about
// one rule — that a rate change never moves money already taken — and that deserved its own file.)
//
// Two things run through everything here.
//
// **Authorization is a property of the route, never of the screen.** Every module below is checked
// from the wrong role, from the right one, from a customer's token, from a vendor's, and from no
// token at all — because "the button is hidden" is not a permission and the panel is not the only
// thing that can call an API.
//
// **A decision has to outlive the person who made it.** Dispute history and dispute evidence are
// append-only in the database, and the tests issue the `UPDATE` and the `DELETE` directly to prove
// the trigger refuses them rather than trusting that no service will ever try.
import { todayIst } from '../src/bookings/booking.rules';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const PRICE = 1_500_000;
/** 25% of the price: what `pay/dev` captures, and therefore the ceiling on any refund. */
const ADVANCE = PRICE / 4;

describe('admin operations (Phase G)', () => {
  let t: TestApp;
  let cityId: number;
  let djCategory: number;
  let support: string;
  let finance: string;
  let verifier: string;
  let vendorToken: string;
  let vendorId: string;
  let serviceId: string;
  let customerToken: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.app.close());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  beforeEach(async () => {
    await t.reset();
    await t.db.query('TRUNCATE coupons CASCADE');
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
    djCategory = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = 'dj'`)).id;
    support = await t.adminLogin('support');
    finance = await t.adminLogin('finance');
    verifier = await t.adminLogin('verifier');
    vendorToken = (await t.login('9811111111', 'partner')).body.accessToken;
    vendorId = (await as(vendorToken).post('/v1/partner/vendor', { businessName: 'Raj DJ', categoryId: djCategory, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    serviceId = (await as(vendorToken).post('/v1/partner/services', { title: 'Wedding DJ', pricePaise: PRICE, unit: 'per_event' }).expect(201)).body.id;
    customerToken = (await t.login('9822222222')).body.accessToken;
  });

  const approve = () => t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [vendorId]);

  let eventNo = 0;
  /** A paid, confirmed booking — which is what every refund and most disputes are about. */
  const booking = async (opts: { pay?: boolean; cust?: string } = {}) => {
    const cust = opts.cust ?? customerToken;
    const event = (await as(cust).post('/v1/events', { title: 'Shaadi', eventType: 'wedding', eventDate: inDays(20 + ++eventNo), cityId }).expect(201)).body;
    const id = (await as(cust).post('/v1/bookings', { eventId: event.id, vendorId, serviceId, slot: 'night' }).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);
    if (opts.pay !== false) await as(cust).post(`/v1/bookings/${id}/pay/dev`).expect(200);
    return id;
  };

  // ============================================================ MODULE 1 — KYC

  describe('vendor verification', () => {
    const submit = () => t.db.query(`UPDATE vendors SET status = 'pending' WHERE id = $1`, [vendorId]);

    it('approves, and the vendor becomes visible to customers', async () => {
      await submit();
      expect((await as(verifier).post(`/v1/admin/vendors/${vendorId}/approve`).expect(200)).body).toMatchObject({ status: 'approved' });
      await t.http().get(`/v1/vendors/${vendorId}`).expect(200);
    });

    it('rejects with a reason, and the reason is on the record', async () => {
      await submit();
      const r = (await as(verifier).post(`/v1/admin/vendors/${vendorId}/reject`, { reason: 'Shop photo is of a different shop' }).expect(200)).body;
      expect(r).toMatchObject({ status: 'rejected', rejectReason: 'Shop photo is of a different shop' });
      await t.http().get(`/v1/vendors/${vendorId}`).expect(404);
    });

    /**
     * The gap Phase G fills. Asking for one more document is neither a rejection nor a suspension:
     * the vendor goes back to a state they can edit, and is told what is missing.
     */
    it('asks for more information without turning the vendor down', async () => {
      await submit();
      const r = (await as(verifier).post(`/v1/admin/vendors/${vendorId}/request-info`, { reason: 'Please upload the GST certificate' }).expect(200)).body;
      expect(r.status).toBe('draft');

      const row = await t.db.one<{ info_requested: string; status: string }>(t.db, 'SELECT info_requested, status FROM vendors WHERE id = $1', [vendorId]);
      expect(row).toMatchObject({ status: 'draft', info_requested: 'Please upload the GST certificate' });
      // The vendor is told, in words they can act on.
      const note = await t.db.one<{ body: string }>(
        t.db,
        `SELECT n.body FROM notifications n JOIN vendors v ON v.user_id = n.user_id WHERE v.id = $1 ORDER BY n.id DESC LIMIT 1`,
        [vendorId],
      );
      expect(note!.body).toContain('GST certificate');

      // Approving afterwards clears the ask, so a stale "we need one more thing" cannot linger.
      await submit();
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/approve`).expect(200);
      expect((await t.db.one(t.db, 'SELECT info_requested FROM vendors WHERE id = $1', [vendorId])).info_requested).toBeNull();
    });

    it('suspends a live vendor and closes what customers were waiting on, then reactivates', async () => {
      await approve();
      const open = await booking({ pay: false });

      const s = (await as(verifier).post(`/v1/admin/vendors/${vendorId}/suspend`, { reason: 'Repeated no-shows' }).expect(200)).body;
      expect(s.status).toBe('on_hold');
      await t.http().get(`/v1/vendors/${vendorId}`).expect(404);
      // A paused vendor cannot honour an unpaid booking, so the customer is not left waiting.
      expect((await t.db.one(t.db, 'SELECT status FROM bookings WHERE id = $1', [open])).status).not.toBe('accepted');

      expect((await as(verifier).post(`/v1/admin/vendors/${vendorId}/reactivate`).expect(200)).body.status).toBe('approved');
      await t.http().get(`/v1/vendors/${vendorId}`).expect(200);
    });

    it('refuses a move the vendor is not in a state for', async () => {
      await submit();
      // Not approved, so there is nothing to suspend.
      expect((await as(verifier).post(`/v1/admin/vendors/${vendorId}/suspend`, { reason: 'x and more' }).expect(409)).body.error.code).toBe('VENDOR_BAD_STATUS');
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/reactivate`).expect(409);
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/approve`).expect(200);
      // Already approved: approving again is refused rather than silently repeated.
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/approve`).expect(409);
    });

    it('every decision is on the audit log, with who made it', async () => {
      await submit();
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/request-info`, { reason: 'Send the GST certificate' }).expect(200);
      await submit();
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/approve`).expect(200);
      await as(verifier).post(`/v1/admin/vendors/${vendorId}/suspend`, { reason: 'Repeated no-shows' }).expect(200);

      const { rows } = await t.db.query(
        `SELECT l.action, a.email FROM admin_audit_log l JOIN admin_users a ON a.id = l.admin_id
          WHERE l.target_type = 'vendor' AND l.target_id = $1 ORDER BY l.id`,
        [vendorId],
      );
      expect(rows.map((r) => r.action)).toEqual(['vendor.request_info', 'vendor.approve', 'vendor.suspend']);
      expect(rows.every((r) => r.email === 'verifier@eventseva.test')).toBe(true);
      // And the vendor's own page shows that history back to the verifier.
      const detail = (await as(verifier).get(`/v1/admin/vendors/${vendorId}`).expect(200)).body;
      expect(detail.history.map((h: { action: string }) => h.action)).toContain('vendor.suspend');
    });

    it('is verifier work: support may look, finance may not, and nobody else gets in', async () => {
      await submit();
      await as(support).get(`/v1/admin/vendors/${vendorId}`).expect(200);
      await as(support).post(`/v1/admin/vendors/${vendorId}/approve`).expect(403);
      await as(finance).get(`/v1/admin/vendors/${vendorId}`).expect(403);
      await as(customerToken).get(`/v1/admin/vendors/${vendorId}`).expect(401);
      await as(vendorToken).post(`/v1/admin/vendors/${vendorId}/approve`).expect(401);
      await t.http().post(`/v1/admin/vendors/${vendorId}/suspend`).send({ reason: 'mine now' }).expect(401);
      // A super admin passes every role gate.
      await as(await t.adminLogin('super')).post(`/v1/admin/vendors/${vendorId}/approve`).expect(200);
    });

    /** Identity documents are private files. Only a verifier (or super) is ever handed a link. */
    it('hands document links to verifiers and to nobody else', async () => {
      await submit();
      await t.db.query(
        `INSERT INTO vendor_documents (vendor_id, doc_type, storage_key, format, status)
         VALUES ($1, 'pan', 'eventseva/vendors/x/docs/pan', 'pdf', 'pending')`,
        [vendorId],
      );
      const asSupport = (await as(support).get(`/v1/admin/vendors/${vendorId}`).expect(200)).body;
      expect(asSupport.documents[0].viewUrl).toBeNull();
      expect(asSupport.documents[0].docType).toBe('pan');
      // The verifier's link is only built when a real Cloudinary is configured; what matters here
      // is that the decision is made by role and not by the caller.
      const asVerifier = (await as(verifier).get(`/v1/admin/vendors/${vendorId}`).expect(200)).body;
      expect(asVerifier.documents[0]).toHaveProperty('viewUrl');
      expect(asVerifier.documents[0].storage_key).toBeUndefined();
    });
  });

  // ======================================================== MODULE 3 — disputes

  describe('disputes', () => {
    const open = async (bookingId: string, over: object = {}) =>
      (await as(customerToken).post(`/v1/bookings/${bookingId}/disputes`, {
        kind: 'service', subject: 'They arrived three hours late', details: 'The DJ reached at 11pm for an 8pm start.', ...over,
      }).expect(201)).body;

    beforeEach(approve);

    it('walks open → under review → resolved, and records the decision', async () => {
      const d = await open(await booking());
      expect(d.status).toBe('open');

      expect((await as(support).post(`/v1/admin/dispute-cases/${d.id}/review`).expect(200)).body.status).toBe('under_review');
      const done = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, {
        decision: 'customer', note: 'Vendor confirmed the delay; a partial refund was agreed.',
      }).expect(200)).body;
      expect(done).toMatchObject({ status: 'resolved', decision: 'customer' });
      expect(done.resolvedAt).toBeTruthy();
      expect(done.events.map((e: { event: string }) => e.event)).toEqual(['opened', 'status_changed', 'decided']);
    });

    /**
     * "Deciding a dispute does not move money by itself — somebody still raises the refund" was
     * true, and the somebody was a person who had just finished deciding the case and had no
     * prompt to do it. Deciding for the customer now raises the *request*; the money still leaves
     * only when finance approves it, with their own 2FA.
     */
    it('deciding for the customer raises the refund request, and does not pay it', async () => {
      const id = await booking();
      const d = await open(id, { amountPaise: 50_000 });
      const done = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, {
        decision: 'customer', note: 'Vendor confirmed the delay.',
      }).expect(200)).body;

      expect(done.refundRequest).toMatchObject({ amountPaise: 50_000, status: 'pending', disputeId: d.id });
      // Still only an ask: nothing has gone back to the customer.
      expect((await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM refunds WHERE booking_id = $1`, [id]))!.n).toBe(0);
      const queue = (await as(finance).get('/v1/admin/refund-requests').expect(200)).body;
      expect(queue.items.filter((r: { disputeId: string | null }) => r.disputeId === d.id)).toHaveLength(1);
    });

    it('does not ask twice when a case is reopened and decided again', async () => {
      const d = await open(await booking(), { amountPaise: 50_000 });
      const first = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'customer', note: 'Agreed.' }).expect(200)).body;
      await as(support).post(`/v1/admin/dispute-cases/${d.id}/reopen`, { note: 'New photos arrived' }).expect(200);
      const second = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'customer', note: 'Still agreed.' }).expect(200)).body;

      expect(second.refundRequest.id).toBe(first.refundRequest.id);
      expect((await as(finance).get('/v1/admin/refund-requests').expect(200)).body.items).toHaveLength(1);
    });

    /** Half of what, rounded which way? A split has no amount this code could derive. */
    it('raises nothing for a decision that is not the customer’s, or has no amount', async () => {
      const split = await open(await booking(), { amountPaise: 50_000 });
      const a = (await as(support).post(`/v1/admin/dispute-cases/${split.id}/resolve`, { decision: 'split', note: 'Half each.' }).expect(200)).body;
      expect(a.refundRequest).toBeUndefined();

      const noAmount = await open(await booking());
      const b = (await as(support).post(`/v1/admin/dispute-cases/${noAmount.id}/resolve`, { decision: 'customer', note: 'Agreed.' }).expect(200)).body;
      expect(b).toMatchObject({ refundRequest: null, refundNote: 'no_amount' });
      expect((await as(finance).get('/v1/admin/refund-requests').expect(200)).body.items).toHaveLength(0);
    });

    /** A dispute on a booking nobody paid for has nothing to refund — and the decision still stands. */
    it('still decides the case when there is nothing to refund', async () => {
      const unpaid = await booking({ pay: false });
      const d = await open(unpaid, { amountPaise: 50_000 });
      const done = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'customer', note: 'Agreed.' }).expect(200)).body;

      expect(done).toMatchObject({ status: 'resolved', decision: 'customer', refundRequest: null });
      expect(done.refundNote).toBe('NOTHING_TO_REFUND');
    });

    it('escalates, and an escalated case still has to be decided', async () => {
      const d = await open(await booking());
      expect((await as(support).post(`/v1/admin/dispute-cases/${d.id}/escalate`, { note: 'Needs a manager' }).expect(200)).body.status).toBe('escalated');
      // Escalated is a stop on the way, not an end.
      expect((await as(support).post(`/v1/admin/dispute-cases/${d.id}/reject`, { note: 'No evidence of a delay' }).expect(200)).body.status).toBe('rejected');
    });

    it('refuses a move the case is not in a state for, and reopens a decided one', async () => {
      const d = await open(await booking());
      await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'vendor', note: 'The customer changed the time' }).expect(200);
      expect((await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'vendor', note: 'again' }).expect(409)).body.error.code).toBe('DISPUTE_BAD_STATUS');
      expect((await as(support).post(`/v1/admin/dispute-cases/${d.id}/reopen`, { note: 'New photos arrived' }).expect(200)).body.status).toBe('under_review');
    });

    it('takes evidence from both sides, and refuses it once the case is closed', async () => {
      const id = await booking();
      const d = await open(id);
      await as(customerToken).post(`/v1/bookings/${id}/disputes/${d.id}/evidence`, { note: 'Here is the call log.' }).expect(200);
      await as(vendorToken).post(`/v1/partner/disputes/${d.id}/evidence`, { note: 'We were held up at the previous venue.' }).expect(200);

      const file = (await as(support).get(`/v1/admin/dispute-cases/${d.id}`).expect(200)).body;
      expect(file.evidence.map((e: { role: string }) => e.role)).toEqual(['customer', 'vendor']);

      await as(support).post(`/v1/admin/dispute-cases/${d.id}/reject`, { note: 'Both sides agree it was traffic' }).expect(200);
      expect((await as(customerToken).post(`/v1/bookings/${id}/disputes/${d.id}/evidence`, { note: 'one more' }).expect(409)).body.error.code).toBe('DISPUTE_CLOSED');
    });

    /** Working notes are the team's. Neither party ever sees one, and the filter is in the query. */
    it('keeps internal notes away from both parties', async () => {
      const id = await booking();
      const d = await open(id);
      await as(support).post(`/v1/admin/dispute-cases/${d.id}/note`, { note: 'Third complaint about this vendor', internal: true }).expect(200);
      await as(support).post(`/v1/admin/dispute-cases/${d.id}/note`, { note: 'We are looking into it.' }).expect(200);

      const mine = (await as(customerToken).get(`/v1/bookings/${id}/disputes/${d.id}`).expect(200)).body;
      expect(mine.events.map((e: { note: string | null }) => e.note)).not.toContain('Third complaint about this vendor');
      expect(mine.events.some((e: { note: string | null }) => e.note === 'We are looking into it.')).toBe(true);

      const theirs = (await as(vendorToken).get(`/v1/partner/disputes/${d.id}`).expect(200)).body;
      expect(JSON.stringify(theirs)).not.toContain('Third complaint');

      // The team sees both.
      expect((await as(support).get(`/v1/admin/dispute-cases/${d.id}`).expect(200)).body.events.filter((e: { internal: boolean }) => e.internal)).toHaveLength(1);
      // And a party cannot write one by asking for it.
      await as(customerToken).post(`/v1/bookings/${id}/disputes/${d.id}/note`, { note: 'secret', internal: true }).expect(200);
      expect((await as(customerToken).get(`/v1/bookings/${id}/disputes/${d.id}`).expect(200)).body
        .events.filter((e: { internal: boolean }) => e.internal)).toHaveLength(0);
    });

    it('asks one side for more, tells them, and moves the case along', async () => {
      const id = await booking();
      const d = await open(id);
      const r = (await as(support).post(`/v1/admin/dispute-cases/${d.id}/request-evidence`, {
        from: 'vendor', note: 'Send the driver’s route log for that evening.',
      }).expect(200)).body;
      expect(r.status).toBe('under_review');
      expect(r.events.some((e: { event: string }) => e.event === 'evidence_requested')).toBe(true);

      const told = await t.db.one<{ body: string }>(
        t.db,
        `SELECT n.body FROM notifications n JOIN vendors v ON v.user_id = n.user_id WHERE v.id = $1 ORDER BY n.id DESC LIMIT 1`,
        [vendorId],
      );
      expect(told!.body).toContain('route log');
    });

    it('one live case per charge, and one per damage report', async () => {
      const id = await booking();
      const charge = await t.db.one<{ id: string }>(
        t.db,
        `INSERT INTO booking_charges (booking_id, kind, description, amount_paise, created_by)
         SELECT $1, 'late_return', 'Two hours over', 50000, customer_id FROM bookings WHERE id = $1 RETURNING id`,
        [id],
      );
      await open(id, { kind: 'charge', chargeId: charge!.id });
      expect((await as(customerToken).post(`/v1/bookings/${id}/disputes`, {
        kind: 'charge', chargeId: charge!.id, subject: 'Same charge again', details: 'Opening a second file',
      }).expect(409)).body.error.code).toBe('DISPUTE_EXISTS');
    });

    it('a charge from another booking cannot be attached', async () => {
      const mine = await booking();
      const other = await booking();
      const charge = await t.db.one<{ id: string }>(
        t.db,
        `INSERT INTO booking_charges (booking_id, kind, description, amount_paise, created_by)
         SELECT $1, 'late_return', 'Two hours over', 50000, customer_id FROM bookings WHERE id = $1 RETURNING id`,
        [other],
      );
      expect((await as(customerToken).post(`/v1/bookings/${mine}/disputes`, {
        kind: 'charge', chargeId: charge!.id, subject: 'Not my charge', details: 'Trying to attach someone else’s',
      }).expect(400)).body.error.code).toBe('CHARGE_NOT_FOUND');
    });

    it('is only reachable by the two sides and the team', async () => {
      const id = await booking();
      const d = await open(id);
      const stranger = (await t.login('9866666666')).body.accessToken;

      await as(stranger).get(`/v1/bookings/${id}/disputes/${d.id}`).expect(404);
      await as(stranger).post(`/v1/bookings/${id}/disputes/${d.id}/evidence`, { note: 'mine now' }).expect(404);
      await as(stranger).post(`/v1/bookings/${id}/disputes`, { kind: 'other', subject: 'Not mine', details: 'Another person’s booking' }).expect(404);
      await as(customerToken).get(`/v1/admin/dispute-cases/${d.id}`).expect(401);
      await t.http().get('/v1/admin/dispute-cases').expect(401);
      // A verifier does KYC, not arguments.
      await as(verifier).get('/v1/admin/dispute-cases').expect(403);
      await as(finance).get('/v1/admin/dispute-cases').expect(200);
    });

    it('filters the queue, and counts what is attached', async () => {
      const a = await open(await booking());
      const b = await open(await booking(), { kind: 'payment' });
      await as(support).post(`/v1/admin/dispute-cases/${b.id}/resolve`, { decision: 'no_fault', note: 'Bank delay, nobody at fault' }).expect(200);

      expect((await as(support).get('/v1/admin/dispute-cases?live=true').expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([a.id]);
      expect((await as(support).get('/v1/admin/dispute-cases?status=resolved').expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([b.id]);
      expect((await as(support).get('/v1/admin/dispute-cases?kind=payment').expect(200)).body.items).toHaveLength(1);
      expect((await as(support).get('/v1/admin/dispute-cases').expect(200)).body.items).toHaveLength(2);
    });

    /** The brief asks for immutable history. A service cannot promise it; the database can. */
    it('the history and the evidence cannot be rewritten, even from SQL', async () => {
      const id = await booking();
      const d = await open(id);
      await as(customerToken).post(`/v1/bookings/${id}/disputes/${d.id}/evidence`, { note: 'The call log' }).expect(200);
      await as(support).post(`/v1/admin/dispute-cases/${d.id}/resolve`, { decision: 'customer', note: 'Upheld' }).expect(200);

      await expect(t.db.query(`UPDATE dispute_events SET note = 'rewritten' WHERE dispute_id = $1`, [d.id])).rejects.toThrow(/append-only/);
      await expect(t.db.query('DELETE FROM dispute_events WHERE dispute_id = $1', [d.id])).rejects.toThrow(/append-only/);
      await expect(t.db.query(`UPDATE dispute_evidence SET note = 'rewritten' WHERE dispute_id = $1`, [d.id])).rejects.toThrow(/append-only/);
      await expect(t.db.query('DELETE FROM dispute_evidence WHERE dispute_id = $1', [d.id])).rejects.toThrow(/append-only/);

      const file = (await as(support).get(`/v1/admin/dispute-cases/${d.id}`).expect(200)).body;
      expect(file.evidence[0].note).toBe('The call log');
      expect(file.decisionNote).toBe('Upheld');
    });

    it('a resolved case must say which way it went, even from SQL', async () => {
      const d = await open(await booking());
      await expect(
        t.db.query(`UPDATE disputes SET status = 'resolved', resolved_at = now(), resolved_by = (SELECT id FROM admin_users LIMIT 1) WHERE id = $1`, [d.id]),
      ).rejects.toThrow(/disputes_resolved_has_decision/);
    });
  });

  // ======================================================== MODULE 4 — refunds

  describe('refund requests', () => {
    beforeEach(approve);

    const ask = (bookingId: string, body: object, token = customerToken) =>
      as(token).post(`/v1/bookings/${bookingId}/refund-requests`, { amountPaise: 100_000, reason: 'Vendor never arrived', ...body });

    it('a customer asks, finance approves, and the money goes out through the existing path', async () => {
      const id = await booking();
      const r = (await ask(id, {}).expect(201)).body;
      expect(r).toMatchObject({ status: 'pending', amountPaise: 100_000, requestedByRole: 'customer' });

      const done = (await as(finance).post(`/v1/admin/refund-requests/${r.id}/approve`, { note: 'Confirmed with the vendor' }).expect(200)).body;
      expect(done.status).toBe('processed');
      expect(done.refundId).toBeTruthy();

      // The refund is a row in the queue that already existed, not a second mechanism.
      const refund = await t.db.one<{ amount_paise: number; reason: string }>(t.db, 'SELECT amount_paise, reason FROM refunds WHERE id = $1', [done.refundId]);
      expect(refund).toMatchObject({ amount_paise: 100_000, reason: 'admin' });
      expect((await t.db.one(t.db, 'SELECT refund_paise FROM bookings WHERE id = $1', [id])).refund_paise).toBe(100_000);
    });

    /** The brief's "validate the refundable amount against captured minus previous refunds". */
    it('refuses more than was ever captured, and more than is left after an earlier refund', async () => {
      const id = await booking();
      const tooMuch = (await ask(id, { amountPaise: PRICE }).expect(400)).body.error;
      expect(tooMuch).toMatchObject({ code: 'REFUND_TOO_HIGH', maxPaise: ADVANCE });

      const first = (await ask(id, { amountPaise: ADVANCE - 50_000 }).expect(201)).body;
      await as(finance).post(`/v1/admin/refund-requests/${first.id}/approve`, {}).expect(200);
      // Only ₹500 of the advance is left.
      expect((await ask(id, { amountPaise: 100_000 }).expect(400)).body.error.maxPaise).toBe(50_000);
      await ask(id, { amountPaise: 50_000 }).expect(201);
    });

    it('refuses a refund on a booking nobody has paid for', async () => {
      const id = await booking({ pay: false });
      expect((await ask(id, {}).expect(409)).body.error.code).toBe('NOTHING_TO_REFUND');
    });

    /** Duplicates, which is the whole reason the live-request index exists. */
    it('allows one live request per booking, and returns the first instead of making a second', async () => {
      const id = await booking();
      const first = (await ask(id, {}).expect(201)).body;
      const again = (await ask(id, { amountPaise: 20_000, reason: 'Trying again' }).expect(201)).body;
      expect(again.id).toBe(first.id);
      expect(again.amountPaise).toBe(100_000);
      expect((await as(finance).get(`/v1/admin/refund-requests?bookingId=${id}`).expect(200)).body.items).toHaveLength(1);

      // Once it is decided, a new one may be raised.
      await as(finance).post(`/v1/admin/refund-requests/${first.id}/reject`, { note: 'Vendor disputes it' }).expect(200);
      const second = (await ask(id, {}).expect(201)).body;
      expect(second.id).not.toBe(first.id);
    });

    it('a retried request with the same key is the same request', async () => {
      const id = await booking();
      const key = 'retry-key-0001';
      const a = (await ask(id, { idempotencyKey: key }).expect(201)).body;
      const b = (await ask(id, { idempotencyKey: key, amountPaise: 999_999 }).expect(201)).body;
      expect(b.id).toBe(a.id);
      expect(b.amountPaise).toBe(100_000);
      expect((await t.db.one(t.db, 'SELECT count(*)::int AS n FROM refund_requests WHERE booking_id = $1', [id])).n).toBe(1);
    });

    it('cannot be approved twice, and a rejected one cannot then be approved', async () => {
      const id = await booking();
      const r = (await ask(id, {}).expect(201)).body;
      await as(finance).post(`/v1/admin/refund-requests/${r.id}/approve`, {}).expect(200);
      expect((await as(finance).post(`/v1/admin/refund-requests/${r.id}/approve`, {}).expect(409)).body.error.code).toBe('REFUND_REQUEST_DECIDED');
      expect((await t.db.one(t.db, 'SELECT refund_paise FROM bookings WHERE id = $1', [id])).refund_paise).toBe(100_000);

      const other = await booking();
      const two = (await ask(other, {}).expect(201)).body;
      await as(finance).post(`/v1/admin/refund-requests/${two.id}/reject`, { note: 'Out of policy' }).expect(200);
      await as(finance).post(`/v1/admin/refund-requests/${two.id}/approve`, {}).expect(409);
      expect((await t.db.one(t.db, 'SELECT refund_paise FROM bookings WHERE id = $1', [other])).refund_paise).toBe(0);
    });

    it('only the team may take a refund off a vendor’s payout', async () => {
      const id = await booking();
      expect((await ask(id, { fromVendorPayout: true }).expect(403)).body.error.field).toBe('fromVendorPayout');
      await as(vendorToken).post(`/v1/partner/bookings/${id}/refund-requests`, {
        amountPaise: 10_000, reason: 'Our fault', fromVendorPayout: true,
      }).expect(403);
      await as(finance).post(`/v1/admin/refund-requests/bookings/${id}`, { amountPaise: 10_000, reason: 'Vendor agreed', fromVendorPayout: true }).expect(201);
    });

    it('shows the history and the ceiling on one booking', async () => {
      const id = await booking();
      const r = (await ask(id, { amountPaise: 60_000 }).expect(201)).body;
      await as(finance).post(`/v1/admin/refund-requests/${r.id}/approve`, {}).expect(200);

      const seen = (await as(customerToken).get(`/v1/bookings/${id}/refund-requests`).expect(200)).body;
      expect(seen).toMatchObject({ capturedPaise: ADVANCE, refundedPaise: 60_000, refundablePaise: ADVANCE - 60_000 });
      expect(seen.requests).toHaveLength(1);
      expect(seen.refunds).toHaveLength(1);
    });

    it('authorization: approving is finance-only, with a fresh 2FA code', async () => {
      const id = await booking();
      const r = (await ask(id, {}).expect(201)).body;

      await as(support).get('/v1/admin/refund-requests').expect(200);
      await as(support).post(`/v1/admin/refund-requests/${r.id}/approve`, {}).expect(403);
      await as(verifier).get('/v1/admin/refund-requests').expect(403);
      await as(customerToken).get('/v1/admin/refund-requests').expect(401);
      await t.http().get('/v1/admin/refund-requests').expect(401);

      const stale = await t.adminLogin('finance', 'stale@eventseva.test', false);
      expect((await as(stale).post(`/v1/admin/refund-requests/${r.id}/approve`, {}).expect(403)).body.error.code).toMatch(/2FA|STEP_UP/i);
      // Still pending: a refused approval must not have moved anything.
      expect((await t.db.one(t.db, 'SELECT status FROM refund_requests WHERE id = $1', [r.id])).status).toBe('pending');
    });

    it('another customer cannot ask about a booking that is not theirs', async () => {
      const id = await booking();
      const stranger = (await t.login('9866666666')).body.accessToken;
      await ask(id, {}, stranger).expect(404);
      await as(stranger).get(`/v1/bookings/${id}/refund-requests`).expect(404);
    });
  });

  // ======================================================== MODULE 5 — coupons

  describe('coupons', () => {
    beforeEach(approve);

    const create = (body: object = {}, token = finance) =>
      as(token).post('/v1/admin/coupons', {
        code: 'SHAADI10', titleEn: '10% off', titleHi: '10% छूट', discountType: 'percent', discountValue: 10,
        maxDiscountPaise: 50_000, minAmountPaise: 500_000, ...body,
      });

    const apply = async (code = 'SHAADI10', token = customerToken) => {
      const id = await booking({ pay: false, cust: token });
      return { id, res: await as(token).post(`/v1/bookings/${id}/coupon`, { code }) };
    };

    it('creates with every restriction the brief lists, and shows them back', async () => {
      const c = (await create({ cityIds: [cityId], vendorIds: [vendorId], maxUses: 100, perCustomerLimit: 2, firstBookingOnly: false }).expect(201)).body;
      expect(c).toMatchObject({ code: 'SHAADI10', maxUses: 100, perCustomerLimit: 2 });
      expect(c.cities).toEqual([{ id: cityId, name: 'Prayagraj' }]);
      expect(c.vendors).toEqual([{ id: vendorId, name: 'Raj DJ' }]);
    });

    /**
     * **Whose city?** The event's, not the vendor's.
     *
     * `progress.txt` carried this as an open question — "a judgement call for a vendor in one city
     * serving an event in another" — and the service had already answered it in a comment: a
     * Diwali offer for Prayagraj is for weddings in Prayagraj, which is what a customer reading
     * the banner understands it to mean. Nothing pinned that down, so the next person to touch
     * the join could have flipped it and every test would still have passed.
     *
     * This is the case that tells the two apart: the vendor is in Prayagraj, the wedding is in
     * Lucknow, and the coupon is for Lucknow.
     */
    it('reads the city off the event, not off the vendor', async () => {
      // Its own city, and cleaned up afterwards: `cities` is seed data that `reset()` leaves alone,
      // so a name shared with another test is a unique violation two tests later.
      const kanpur = (await t.db.one<{ id: number }>(t.db, `INSERT INTO cities (name, name_hi, state) VALUES ('Kanpur', 'कानपुर', 'UP') RETURNING id`))!.id;
      await create({ cityIds: [kanpur] }).expect(201);

      // The vendor stays in Prayagraj; only the event moves.
      const event = (await as(customerToken).post('/v1/events', {
        title: 'Shaadi', eventType: 'wedding', eventDate: inDays(40), cityId: kanpur,
      }).expect(201)).body;
      const id = (await as(customerToken).post('/v1/bookings', { eventId: event.id, vendorId, serviceId, slot: 'night' }).expect(201)).body.id;
      await as(vendorToken).post(`/v1/partner/bookings/${id}/accept`).expect(200);

      // Allowed: a Kanpur coupon on a Kanpur wedding, whoever is supplying it.
      await as(customerToken).post(`/v1/bookings/${id}/coupon`, { code: 'SHAADI10' }).expect(200);

      // And the other way round: the same vendor, a Prayagraj event, a Kanpur-only coupon.
      const home = await booking({ pay: false });
      const err = (await as(customerToken).post(`/v1/bookings/${home}/coupon`, { code: 'SHAADI10' }).expect(400)).body.error;
      expect(err).toMatchObject({ code: 'COUPON_NOT_APPLICABLE', reason: 'city' });

      // `cities` is seed data that `reset()` leaves alone, so this one has to go or it leaks into
      // every suite after this file. The event still points at it, so clear the booking family
      // first — which `reset()` already knows how to do.
      await t.reset();
      await t.db.query('DELETE FROM cities WHERE id = $1', [kanpur]);
    });

    it('a city restriction keeps it out of other cities', async () => {
      const other = (await t.db.one<{ id: number }>(t.db, `INSERT INTO cities (name, name_hi, state) VALUES ('Lucknow', 'लखनऊ', 'UP') RETURNING id`))!.id;
      await create({ cityIds: [other] }).expect(201);
      const { res } = await apply();
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'COUPON_NOT_APPLICABLE', reason: 'city' });

      // Opened up to this city, the same coupon works.
      const id = (await as(finance).get('/v1/admin/coupons').expect(200)).body.items[0].id;
      await as(finance).patch(`/v1/admin/coupons/${id}`, { cityIds: [other, cityId] }).expect(200);
      expect((await apply()).res.status).toBe(200);
    });

    it('a vendor restriction keeps it off other vendors', async () => {
      const otherVendorToken = (await t.login('9844444444', 'partner')).body.accessToken;
      const otherVendor = (await as(otherVendorToken).post('/v1/partner/vendor', { businessName: 'Other DJ', categoryId: djCategory, cityId, area: 'Katra' }).expect(201)).body.id;
      // Room for three uses by one customer, so the point being tested is the restriction and
      // not the per-customer limit.
      await create({ vendorIds: [otherVendor], perCustomerLimit: 3 }).expect(201);

      const { res } = await apply();
      expect(res.body.error).toMatchObject({ reason: 'vendor' });

      const id = (await as(finance).get('/v1/admin/coupons').expect(200)).body.items[0].id;
      await as(finance).patch(`/v1/admin/coupons/${id}`, { vendorIds: [vendorId] }).expect(200);
      expect((await apply()).res.status).toBe(200);
      // An empty list is "no restriction", not "nobody".
      await as(finance).patch(`/v1/admin/coupons/${id}`, { vendorIds: [] }).expect(200);
      expect((await apply()).res.status).toBe(200);
    });

    it('an expired or deactivated coupon cannot be used', async () => {
      await create().expect(201);
      const id = (await as(finance).get('/v1/admin/coupons').expect(200)).body.items[0].id;

      // `valid_until` must stay after `valid_from`; the database says so, so both move.
      await t.db.query(`UPDATE coupons SET valid_from = now() - interval '7 days', valid_until = now() - interval '1 day' WHERE id = $1`, [id]);
      expect((await apply()).res.body.error.code).toBe('COUPON_INVALID');

      await t.db.query(`UPDATE coupons SET valid_until = now() + interval '30 days' WHERE id = $1`, [id]);
      expect((await apply()).res.status).toBe(200);

      await as(finance).patch(`/v1/admin/coupons/${id}`, { isActive: false }).expect(200);
      expect((await apply()).res.body.error.code).toBe('COUPON_INVALID');
    });

    it('holds the usage limit, and the per-customer limit', async () => {
      await create({ maxUses: 1, perCustomerLimit: 1 }).expect(201);
      expect((await apply()).res.status).toBe(200);
      // The same customer again.
      expect((await apply()).res.body.error.code).toBe('COUPON_ALREADY_USED');
      // And a different one, now that the only use is held.
      const other = (await t.login('9855555555')).body.accessToken;
      expect((await apply('SHAADI10', other)).res.body.error.code).toBe('COUPON_USED_UP');
    });

    /**
     * Two customers racing for the last use. `CouponsService` locks the coupon row, so the two
     * applies queue rather than both reading "0 used" — which is the only way a limit of one can
     * actually mean one.
     */
    it('two customers racing for the last use: exactly one gets it', async () => {
      await create({ maxUses: 1, perCustomerLimit: 1 }).expect(201);
      const a = customerToken;
      const b = (await t.login('9855555555')).body.accessToken;
      const bookingA = await booking({ pay: false, cust: a });
      const bookingB = await booking({ pay: false, cust: b });

      const [ra, rb] = await Promise.all([
        as(a).post(`/v1/bookings/${bookingA}/coupon`, { code: 'SHAADI10' }),
        as(b).post(`/v1/bookings/${bookingB}/coupon`, { code: 'SHAADI10' }),
      ]);
      const codes = [ra.status, rb.status].sort();
      expect(codes).toEqual([200, 409]);
      expect((await t.db.one(t.db, `SELECT count(*)::int AS n FROM coupon_redemptions WHERE status <> 'released'`)).n).toBe(1);
    });

    it('the discount is the server’s, and the booking amount is the floor', async () => {
      await create({ minAmountPaise: PRICE + 1 }).expect(201);
      expect((await apply()).res.body.error).toMatchObject({ reason: 'min_amount' });

      const id = (await as(finance).get('/v1/admin/coupons').expect(200)).body.items[0].id;
      await as(finance).patch(`/v1/admin/coupons/${id}`, { minAmountPaise: 0 }).expect(200);
      const { res } = await apply();
      // 10% of ₹15,000 is ₹1,500, capped at the coupon's ₹500 ceiling. Nothing the client sent.
      expect(res.body.discountPaise).toBe(50_000);
    });

    it('refuses a code that already exists, a percent over 100, and dates that run backwards', async () => {
      await create().expect(201);
      expect((await create().expect(409)).body.error.code).toBe('COUPON_EXISTS');
      await create({ code: 'OVER', discountValue: 101 }).expect(400);
      await create({ code: 'BACKWARDS', validFrom: inDays(5), validUntil: inDays(1) }).expect(400);
      await create({ code: 'NOCITY', cityIds: [99_999] }).expect(400);
      await create({ code: 'NOVENDOR', vendorIds: ['11111111-1111-1111-1111-111111111111'] }).expect(400);
    });

    it('is finance work, and every change is on the audit log', async () => {
      await as(support).get('/v1/admin/coupons').expect(403);
      await as(verifier).post('/v1/admin/coupons', {}).expect(403);
      await as(customerToken).get('/v1/admin/coupons').expect(401);
      await t.http().get('/v1/admin/coupons').expect(401);

      const c = (await create().expect(201)).body;
      await as(finance).patch(`/v1/admin/coupons/${c.id}`, { isActive: false }).expect(200);
      const { rows } = await t.db.query(
        `SELECT action FROM admin_audit_log WHERE target_type = 'coupon' AND target_id = $1 ORDER BY id`,
        [String(c.id)],
      );
      expect(rows.map((r) => r.action)).toEqual(['coupon.create', 'coupon.update']);
    });
  });
});
