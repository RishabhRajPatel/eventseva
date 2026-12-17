// Phase E — damage, missing items and repair.
//
// Two things are checked everywhere in here.
//
// First, that a report can never bill for more than the return actually counted. A line that came
// back with three broken chairs may carry one report for three or three reports for one; what it may
// not carry is four, however the reports are split up, and however many times the vendor presses the
// button.
//
// Second, that the yard's five numbers still add up — before a repair, during it, and after. Phase C
// made `total = available + booked + out + damaged + maintenance` true; nothing here is allowed to
// make it false, and every scenario that moves stock ends by reading it back from the database.
import { todayIst } from '../src/bookings/booking.rules';
import { StockService } from '../src/inventory/stock.service';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;

describe('damage, missing items and repair', () => {
  let t: TestApp;
  let stock: StockService;
  let cityId: number;
  let vendorToken: string;
  let vendorId: string;
  let categories: { id: string; key: string | null }[];
  const DAY = inDays(3);
  const NEXT = inDays(4);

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

  let itemNo = 0;
  const serviceId = async () => (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [vendorId])).id as string;

  /**
   * A confirmed rental for `qty` chairs, dispatched and delivered, with the return counted as
   * `returned / damaged / missing`. That is the state every report in this file starts from —
   * a report describes a return that has actually been counted.
   */
  const returned = async (counts: { returned: number; damaged: number; missing: number }, opts: { qty?: number; phone?: string; condition?: string; defects?: string } = {}) => {
    const qty = opts.qty ?? 20;
    const chair = (await as(vendorToken).post('/v1/partner/inventory', {
      name: `Plastic chair ${++itemNo}`, categoryId: cat('furniture'), unit: 'piece', rentPaise: 1_000,
      totalQty: 100, depositPaise: 500, damagePaise: 30_000, missingPaise: 50_000,
    }).expect(201)).body;

    const cToken = (await t.login(opts.phone ?? '9833333333')).body.accessToken;
    const event = (await as(cToken).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId,
      venueAddress: '14 Civil Lines, Prayagraj', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    const bookingId = (await as(cToken).post('/v1/engine-bookings', {
      eventId: event.id, serviceId: await serviceId(), startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'),
      lines: [{ itemId: chair.id, qty }],
    }).expect(201)).body.id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${bookingId}/accept`).expect(200);
    await as(cToken).post(`/v1/bookings/${bookingId}/pay/dev`).expect(200);

    const lineId = (await as(vendorToken).get(`/v1/partner/bookings/${bookingId}/rental`).expect(200)).body.lines[0].id as string;
    await as(vendorToken).post(`/v1/partner/bookings/${bookingId}/rental/dispatch`, {
      lines: [{ lineId, qty, ...(opts.condition ? { condition: opts.condition } : {}), ...(opts.defects ? { defects: opts.defects } : {}) }],
    }).expect(200);
    await as(vendorToken).post(`/v1/partner/bookings/${bookingId}/rental/deliver`, { lines: [{ lineId, qty }] }).expect(200);
    await as(vendorToken).post(`/v1/partner/bookings/${bookingId}/rental/return`, {
      lines: [{ lineId, ...counts }],
    }).expect(200);

    return { bookingId, lineId, chair, customerToken: cToken, qty };
  };

  const open = (bookingId: string, body: object) => as(vendorToken).post(`/v1/partner/bookings/${bookingId}/damage-reports`, body);
  const report = async (id: string) => (await as(vendorToken).get(`/v1/partner/damage-reports/${id}`).expect(200)).body;
  const item = async (id: string) => (await as(vendorToken).get(`/v1/partner/inventory/${id}`).expect(200)).body;
  /** Phase C's invariant, read from the database rather than from any API's own answer. */
  const consistent = async () => expect(await stock.inconsistent()).toEqual([]);

  const DAMAGE = { kind: 'damage', category: 'broken', description: 'Two legs snapped off' } as const;

  // ---------- what a report may describe ----------

  describe('opening a report', () => {
    it('a clean return has nothing to report', async () => {
      const b = await returned({ returned: 20, damaged: 0, missing: 0 });
      const err = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1 }).expect(400)).body.error;
      expect(err.code).toBe('NOTHING_COUNTED');
      await consistent();
    });

    it('carries the condition the item left the yard in, without being told it again', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 }, { condition: 'used', defects: 'One leg already wobbly' });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;

      // The "before" is what was written down at dispatch — not what the vendor remembers now.
      expect(r).toMatchObject({ conditionBefore: 'used', dispatchNote: 'One leg already wobbly', conditionAfter: 'needs_repair' });
      expect(r.status).toBe('open');
      // And nobody has been blamed for anything yet.
      expect(r.responsibleParty).toBe('undetermined');
    });

    it('refuses to report more than the return counted', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const err = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 4 }).expect(409)).body.error;
      expect(err).toMatchObject({ code: 'ALREADY_REPORTED', counted: 3, alreadyReported: 0, remaining: 3 });
    });

    /**
     * The duplicate guard, which is the one that matters: three separate reports of one chair each
     * are fine, a fourth is not. Without this a vendor could open a report per glance at the pile.
     */
    it('counts every report against the same three chairs', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      for (let i = 0; i < 3; i += 1) {
        await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1, description: `Chair ${i + 1} broken` }).expect(201);
      }
      const err = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1 }).expect(409)).body.error;
      expect(err).toMatchObject({ counted: 3, alreadyReported: 3, remaining: 0 });

      // A withdrawn report gives its units back to the count, because it is no longer claiming them.
      const list = (await as(vendorToken).get(`/v1/partner/bookings/${b.bookingId}/damage-reports`).expect(200)).body.items;
      await as(vendorToken).post(`/v1/partner/damage-reports/${list[0].id}/withdraw`, { note: 'Looked again, it was fine' }).expect(200);
      await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1 }).expect(201);
    });

    it('a partial return can be reported for what is short, and not for what came back', async () => {
      const b = await returned({ returned: 15, damaged: 3, missing: 2 });
      await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201);
      await open(b.bookingId, { kind: 'missing', category: 'not_returned', description: 'Two never came back', lineId: b.lineId, qty: 2 }).expect(201);
      // Damage and missing are counted separately: 3 of one, 2 of the other, and no borrowing.
      expect((await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1 }).expect(409)).body.error.code).toBe('ALREADY_REPORTED');
      await consistent();
    });

    it('refuses a line from another booking, and absurd quantities', async () => {
      const a = await returned({ returned: 17, damaged: 3, missing: 0 });
      const b = await returned({ returned: 17, damaged: 3, missing: 0 }, { phone: '9844444444' });
      expect((await open(a.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 1 }).expect(400)).body.error.code).toBe('VALIDATION');
      for (const qty of [0, -1, 1.5]) {
        await open(a.bookingId, { ...DAMAGE, lineId: a.lineId, qty }).expect(400);
      }
      expect((await as(vendorToken).get(`/v1/partner/bookings/${a.bookingId}/damage-reports`).expect(200)).body.items).toEqual([]);
    });
  });

  // ---------- missing items (STEP 5) ----------

  describe('a missing item', () => {
    it('records the two counts it is the difference between, and blames nobody', async () => {
      const b = await returned({ returned: 18, damaged: 0, missing: 2 });
      const r = (await open(b.bookingId, {
        kind: 'missing', category: 'not_returned', description: 'Two chairs did not come back', lineId: b.lineId, qty: 2,
      }).expect(201)).body;

      expect(r).toMatchObject({ kind: 'missing', qty: 2, expectedQty: 20, returnedQty: 18 });
      // The whole point of STEP 5: no code path puts the customer on the hook by itself.
      expect(r.responsibleParty).toBe('undetermined');
      expect(r.status).toBe('open');
      expect(r.repairStatus).toBe('not_required');
    });

    it('cannot be repaired, because it is not there to mend', async () => {
      const b = await returned({ returned: 18, damaged: 0, missing: 2 });
      const r = (await open(b.bookingId, { kind: 'missing', category: 'lost', description: 'Lost at the venue', lineId: b.lineId, qty: 2 }).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'in_progress' }).expect(400)).body.error.code).toBe('REPAIR_KIND');
    });

    it('is settled by a person naming who is answerable, and why', async () => {
      const b = await returned({ returned: 18, damaged: 0, missing: 2 });
      const r = (await open(b.bookingId, { kind: 'missing', category: 'lost', description: 'Two short', lineId: b.lineId, qty: 2 }).expect(201)).body;
      const done = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/resolve`, {
        responsibleParty: 'no_fault', resolution: 'Found them in our own lorry the next morning.',
      }).expect(200)).body;

      expect(done).toMatchObject({ status: 'resolved', responsibleParty: 'no_fault' });
      expect(done.resolvedAt).toBeTruthy();
      expect(done.history.map((h: { event: string }) => h.event)).toEqual(expect.arrayContaining(['opened', 'responsibility_set', 'resolved']));
    });
  });

  // ---------- money (STEP 8) ----------

  describe('the charge', () => {
    it('is raised only when the vendor asks, and is proposed rather than taken', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      // Opening a report moves no money at all.
      expect(r.chargeId).toBeNull();

      const charged = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201)).body;
      expect(charged.chargeId).toBeTruthy();
      const rental = (await as(vendorToken).get(`/v1/partner/bookings/${b.bookingId}/rental`).expect(200)).body;
      const charge = rental.charges.find((c: { id: string }) => c.id === charged.chargeId);
      // 3 × ₹300, proposed — the customer has not been debited, only asked.
      expect(charge).toMatchObject({ kind: 'damage', amountPaise: 90_000, status: 'proposed' });
    });

    it('cannot exceed the rate agreed in the booking, and cannot be raised twice', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;

      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, { amountPaise: 90_001 }).expect(400)).body.error)
        .toMatchObject({ code: 'CHARGE_TOO_HIGH', maxPaise: 90_000 });
      // Less than the agreed rate is always allowed.
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, { amountPaise: 50_000 }).expect(201);
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(409)).body.error.code).toBe('CHARGE_EXISTS');
    });

    it('stops asking when the customer is found not to be answerable', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const { chargeId } = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201)).body;

      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/resolve`, {
        responsibleParty: 'vendor', resolution: 'Our own lorry crushed them on the way back.',
      }).expect(200);

      const rental = (await as(vendorToken).get(`/v1/partner/bookings/${b.bookingId}/rental`).expect(200)).body;
      expect(rental.charges.find((c: { id: string }) => c.id === chargeId).status).toBe('waived');
    });

    it('goes away with a withdrawn report', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const { chargeId } = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/withdraw`, { note: 'Our mistake' }).expect(200);

      const rental = (await as(vendorToken).get(`/v1/partner/bookings/${b.bookingId}/rental`).expect(200)).body;
      expect(rental.charges.find((c: { id: string }) => c.id === chargeId).status).toBe('waived');
    });
  });

  // ---------- the two charge paths ----------
  //
  // A counted return bills the line the moment it is counted; a report on the same units bills it
  // again. Until these were reconciled both charges stood, each perfectly ordinary on its own, and
  // the customer was asked for the same three chairs twice.

  describe('a counted return and a report on the same units', () => {
    type Charge = { id: string; status: string; amountPaise: number; description: string };
    const live = (charges: Charge[]) => charges.filter((c) => c.status !== 'waived');
    const chargesOf = async (bookingId: string) =>
      (await as(vendorToken).get(`/v1/partner/bookings/${bookingId}/rental`).expect(200)).body.charges as Charge[];

    it('bill the three chairs once: the report takes the charge over from the count', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      // The count has already asked for 3 × ₹300 without anybody opening a report.
      expect(live(await chargesOf(b.bookingId)).map((c) => c.amountPaise)).toEqual([90_000]);

      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const { chargeId } = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201)).body;

      const after = await chargesOf(b.bookingId);
      // Two rows, one sum: the count's charge gave way and says why.
      expect(live(after).map((c) => c.amountPaise)).toEqual([90_000]);
      expect(live(after)[0].id).toBe(chargeId);
      const gaveWay = after.find((c) => c.id !== chargeId)!;
      expect(gaveWay.status).toBe('waived');
      expect(after.reduce((n, c) => n + (c.status === 'waived' ? 0 : c.amountPaise), 0)).toBe(90_000);
    });

    it('a part of the count survives when the report covers only part of it', async () => {
      // 3 broken at ₹300 and 2 missing at ₹500 — the count asks for ₹1,700 in one go.
      const b = await returned({ returned: 15, damaged: 3, missing: 2 });
      expect(live(await chargesOf(b.bookingId)).map((c) => c.amountPaise)).toEqual([190_000]);

      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201);

      // ₹900 moved onto the report; the ₹1,000 for the two missing chairs is still the count's.
      const after = live(await chargesOf(b.bookingId));
      expect(after.reduce((n, c) => n + c.amountPaise, 0)).toBe(190_000);
      expect(after.map((c) => c.amountPaise).sort((x, y) => x - y)).toEqual([90_000, 100_000]);
    });

    it('a charge the customer has already answered is not quietly rewritten', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const counted = live(await chargesOf(b.bookingId))[0];
      await as(b.customerToken).post(`/v1/bookings/${b.bookingId}/charges/${counted.id}`, { decision: 'accept' }).expect(200);

      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const err = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(409)).body.error;
      expect(err.code).toBe('ALREADY_CHARGED');
      expect(err.chargeId).toBe(counted.id);

      // And the customer's ₹900 is exactly as they accepted it.
      expect((await chargesOf(b.bookingId)).find((c) => c.id === counted.id)).toMatchObject({ status: 'accepted', amountPaise: 90_000 });
    });

    it('re-counting the return bills only what no report is asking for', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const { chargeId } = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(201)).body;

      // The vendor counts again and finds two more short. The earlier count's charge is replaced;
      // the report's is not — it is the report's to waive, and it keeps its evidence.
      await as(vendorToken).post(`/v1/partner/bookings/${b.bookingId}/rental/return`, {
        lines: [{ lineId: b.lineId, returned: 15, damaged: 3, missing: 2 }],
      }).expect(200);

      const after = live(await chargesOf(b.bookingId));
      expect(after.find((c) => c.id === chargeId)).toMatchObject({ amountPaise: 90_000 });
      // ₹1,900 is the whole line at the agreed rates; ₹900 of it is already on the report.
      expect(after.reduce((n, c) => n + c.amountPaise, 0)).toBe(190_000);
    });
  });

  // ---------- the escalation queue ----------

  describe('an escalated report', () => {
    const adminAs = (token: string) => ({
      get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
      post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    });

    const escalated = async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/escalate`, { note: 'They will not answer.' }).expect(200);
      return { ...b, reportId: r.id as string };
    };

    it('is in the queue, and taking it up says so without deciding anything', async () => {
      const { reportId } = await escalated();
      const admin = await t.adminLogin('support');

      const queue = (await adminAs(admin).get('/v1/admin/damage-reports').expect(200)).body;
      expect(queue.items.map((i: { id: string }) => i.id)).toContain(reportId);
      expect(queue.items.find((i: { id: string }) => i.id === reportId).status).toBe('escalated');

      const taken = (await adminAs(admin).post(`/v1/admin/damage-reports/${reportId}/review`, { note: 'Reading the photos.' }).expect(200)).body;
      expect(taken.status).toBe('under_review');
      // Still waiting on the team: started is not finished, and it must not drop out of the queue.
      expect((await adminAs(admin).get('/v1/admin/damage-reports').expect(200)).body.items.map((i: { id: string }) => i.id)).toContain(reportId);
      // Nothing was decided by looking at it.
      expect(taken.responsibleParty).toBe('undetermined');
      expect(taken.resolvedAt).toBeNull();
    });

    it('is taken up by an admin writing on it, without a second button', async () => {
      const { reportId } = await escalated();
      const admin = await t.adminLogin('support');
      const after = (await adminAs(admin).post(`/v1/admin/damage-reports/${reportId}/comment`, { note: 'Asked the vendor for the dispatch photo.' }).expect(200)).body;
      expect(after.status).toBe('under_review');
      expect(after.history.map((h: { event: string }) => h.event)).toEqual(expect.arrayContaining(['escalated', 'comment', 'status_changed']));
    });

    it('stays the team\'s to close once they have started on it', async () => {
      const { reportId } = await escalated();
      const admin = await t.adminLogin('support');
      await adminAs(admin).post(`/v1/admin/damage-reports/${reportId}/review`).expect(200);

      const err = (await as(vendorToken).post(`/v1/partner/damage-reports/${reportId}/resolve`, {
        responsibleParty: 'customer', resolution: 'We will settle it ourselves.',
      }).expect(409)).body.error;
      expect(err.code).toBe('REPORT_ESCALATED');

      const decided = (await adminAs(admin).post(`/v1/admin/damage-reports/${reportId}/decide`, {
        responsibleParty: 'shared', resolution: 'Half each: the stack was loaded badly and the venue floor was wet.',
      }).expect(200)).body;
      expect(decided).toMatchObject({ status: 'resolved', responsibleParty: 'shared' });
    });

    it('cannot be taken up before anybody escalated it', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const admin = await t.adminLogin('support');
      expect((await adminAs(admin).post(`/v1/admin/damage-reports/${r.id}/review`).expect(409)).body.error.code).toBe('REPORT_NOT_ESCALATED');
    });

    it('is not the verifier\'s, and not a stranger\'s', async () => {
      const { reportId } = await escalated();
      await t.http().get('/v1/admin/damage-reports').expect(401);
      const verifier = await t.adminLogin('verifier');
      await adminAs(verifier).get('/v1/admin/damage-reports').expect(403);
      await adminAs(verifier).post(`/v1/admin/damage-reports/${reportId}/review`).expect(403);
    });
  });

  // ---------- repair (STEP 6) ----------

  describe('repair', () => {
    /**
     * The whole point of the phase, end to end: three chairs come back broken, the vendor verifies
     * the return (which puts them in the damaged bucket), mends them, and the yard gets them back.
     */
    it('walks requested → in progress → repaired, and the chairs come back to the pool', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      await as(vendorToken).post(`/v1/partner/bookings/${b.bookingId}/rental/verify`).expect(200);

      // Phase C put them in the damaged bucket, out of the bookable pool.
      expect(await item(b.chair.id)).toMatchObject({ totalQty: 100, damagedQty: 3, availableNow: 97 });

      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3, estimatedCostPaise: 60_000 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'requested' }).expect(200);
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'in_progress' }).expect(200);
      // Still out of the pool while they are being mended.
      expect(await item(b.chair.id)).toMatchObject({ damagedQty: 3, availableNow: 97 });

      const done = (await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, {
        status: 'repaired', expensePaise: 45_000, note: 'New legs fitted',
      }).expect(200)).body;
      expect(done).toMatchObject({ repairStatus: 'repaired', actualCostPaise: 45_000 });
      expect(done.repairedAt).toBeTruthy();

      // Back in the yard, and the ledger says how they got there.
      expect(await item(b.chair.id)).toMatchObject({ totalQty: 100, damagedQty: 0, availableNow: 100 });
      const moves = (await as(vendorToken).get(`/v1/partner/inventory/${b.chair.id}/movements`).expect(200)).body.items;
      expect(moves.some((m: { kind: string; qty: number }) => m.kind === 'repaired' && m.qty === 3)).toBe(true);
      await consistent();
    });

    it('a write-off takes them out of the yard for good', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      await as(vendorToken).post(`/v1/partner/bookings/${b.bookingId}/rental/verify`).expect(200);
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;

      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'written_off', note: 'Beyond mending' }).expect(200);
      expect(await item(b.chair.id)).toMatchObject({ totalQty: 97, damagedQty: 0, availableNow: 97 });
      await consistent();
    });

    it('will not finish the same repair twice', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      await as(vendorToken).post(`/v1/partner/bookings/${b.bookingId}/rental/verify`).expect(200);
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'repaired' }).expect(200);

      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'repaired' }).expect(409)).body.error.code).toBe('REPAIR_DONE');
      // And the chairs were not put back a second time.
      expect(await item(b.chair.id)).toMatchObject({ totalQty: 100, damagedQty: 0, availableNow: 100 });
      await consistent();
    });

    it('cannot mend more than the yard has broken', async () => {
      // The return is counted but not verified, so nothing is in the damaged bucket yet.
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'repaired' }).expect(409)).body.error.code).toBe('STOCK_SHORT');
      await consistent();
    });
  });

  // ---------- the argument (STEP 7) ----------

  describe('the dispute', () => {
    it('the customer sees the report, answers it, and both sides are on the record', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      const c = as(b.customerToken);

      const seen = (await c.get(`/v1/bookings/${b.bookingId}/damage-reports`).expect(200)).body.items;
      expect(seen).toHaveLength(1);
      expect(seen[0].description).toBe('Two legs snapped off');

      await c.post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/comment`, { note: 'They were already cracked when they arrived.' }).expect(200);
      const after = (await c.post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/respond`, {
        decision: 'dispute', note: 'Not our doing.',
      }).expect(200)).body;

      expect(after.status).toBe('disputed');
      const events = after.history.map((h: { event: string; actorRole: string }) => `${h.actorRole}:${h.event}`);
      expect(events).toEqual(['vendor:opened', 'customer:comment', 'customer:status_changed']);
    });

    it('either side can send it to the EventSeva team, and then the vendor cannot close it', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(b.customerToken).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/escalate`, { note: 'Please look at this.' }).expect(200);

      expect((await report(r.id)).status).toBe('escalated');
      // A vendor settling their own escalated claim would make escalation meaningless.
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/resolve`, {
        responsibleParty: 'customer', resolution: 'They broke them.',
      }).expect(409)).body.error.code).toBe('REPORT_ESCALATED');
    });

    it('a closed report takes no more comments, evidence or answers', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/resolve`, {
        responsibleParty: 'shared', resolution: 'Split the cost between us.',
      }).expect(200);

      for (const [path, body] of [['comment', { note: 'One more thing' }], ['evidence', { note: 'A late photo' }]] as const) {
        expect((await as(b.customerToken).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/${path}`, body).expect(409)).body.error.code).toBe('REPORT_CLOSED');
      }
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/withdraw`, {}).expect(409)).body.error.code).toBe('REPORT_CLOSED');
    });
  });

  // ---------- evidence (STEP 7, and the security section) ----------

  describe('evidence', () => {
    it('is added by both sides and never replaces what was there', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3, note: 'Photographed on arrival' }).expect(201)).body;

      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/evidence`, { note: 'The repair quote came to ₹450.' }).expect(200);
      const after = (await as(b.customerToken).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/evidence`, {
        role: 'before', note: 'Here is my own photo from the mandap.',
      }).expect(200)).body;

      expect(after.evidence).toHaveLength(2);
      expect(after.evidence.map((e: { uploadedRole: string }) => e.uploadedRole)).toEqual(['vendor', 'customer']);
    });

    /**
     * "Prevent evidence replacement without history" is not a promise a service can keep on its own —
     * it is one `UPDATE` away from being broken, and the row would simply change with nothing to say
     * it had. So the database refuses, and this is the test that it does.
     */
    it('cannot be rewritten or deleted, even straight from SQL', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/evidence`, { note: 'The original statement.' }).expect(200);

      await expect(t.db.query(`UPDATE damage_evidence SET note = 'something else' WHERE report_id = $1`, [r.id]))
        .rejects.toThrow(/append-only/);
      await expect(t.db.query(`DELETE FROM damage_evidence WHERE report_id = $1`, [r.id])).rejects.toThrow(/append-only/);
      await expect(t.db.query(`UPDATE damage_report_events SET note = 'rewritten' WHERE report_id = $1`, [r.id]))
        .rejects.toThrow(/append-only/);

      expect((await report(r.id)).evidence[0].note).toBe('The original statement.');
    });

    it('refuses a photo that is not the uploader\'s own', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      // A believable-looking signature over somebody else's folder.
      const stolen = { publicId: 'eventseva/vendors/00000000-0000-0000-0000-000000000000/media/x', version: 1, signature: 'a'.repeat(40) };
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/evidence`, { photos: [stolen] }).expect(403)).body.error.code).toBe('UPLOAD_INVALID');
      // A customer pointing at a vendor's folder is refused the same way.
      expect((await as(b.customerToken).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/evidence`, { photos: [stolen] }).expect(403)).body.error.code).toBe('UPLOAD_INVALID');
      expect((await report(r.id)).evidence).toEqual([]);
    });

    it('needs a photo or something written; empty is not evidence', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
      expect((await as(vendorToken).post(`/v1/partner/damage-reports/${r.id}/evidence`, {}).expect(400)).body.error.code).toBe('VALIDATION');
    });
  });

  // ---------- who may see any of it ----------

  describe('authorization', () => {
    it('another vendor, another customer and a stranger reach none of it', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;

      const rival = await makeVendor('9855555555', 'Rival Tent House');
      const other = (await t.login('9866666666')).body.accessToken;

      // A rival vendor: 404 on reading it, and on every way of touching it.
      await as(rival.token).get(`/v1/partner/damage-reports/${r.id}`).expect(404);
      await as(rival.token).post(`/v1/partner/damage-reports/${r.id}/evidence`, { note: 'mine now' }).expect(404);
      await as(rival.token).post(`/v1/partner/damage-reports/${r.id}/repair`, { status: 'repaired' }).expect(404);
      await as(rival.token).post(`/v1/partner/damage-reports/${r.id}/charge`, {}).expect(404);
      expect((await as(rival.token).get('/v1/partner/damage-reports').expect(200)).body.items).toEqual([]);

      // Another customer: the same 404, not a 403 that would confirm the report exists.
      await as(other).get(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}`).expect(404);
      await as(other).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/respond`, { decision: 'accept' }).expect(404);

      // And no token at all.
      await t.http().get(`/v1/partner/damage-reports/${r.id}`).expect(401);
      await t.http().get(`/v1/bookings/${b.bookingId}/damage-reports`).expect(401);

      expect((await report(r.id)).evidence).toEqual([]);
    });

    it('a customer cannot reach the vendor\'s routes, nor a vendor the customer\'s answer', async () => {
      const b = await returned({ returned: 17, damaged: 3, missing: 0 });
      const r = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;

      await as(b.customerToken).get('/v1/partner/damage-reports').expect(403);
      await as(b.customerToken).post(`/v1/partner/damage-reports/${r.id}/resolve`, { responsibleParty: 'vendor', resolution: 'no' }).expect(403);
      // The vendor answering on the customer's behalf would make the dispute theatre.
      await as(vendorToken).post(`/v1/bookings/${b.bookingId}/damage-reports/${r.id}/respond`, { decision: 'accept' }).expect(404);
    });
  });

  // ---------- the yard, after all of it ----------

  it('the five numbers still add up after a report, a charge and a repair', async () => {
    const b = await returned({ returned: 15, damaged: 3, missing: 2 });
    await as(vendorToken).post(`/v1/partner/bookings/${b.bookingId}/rental/verify`).expect(200);
    // 2 gone for good, 3 in the damaged bucket: 98 owned, 95 usable.
    expect(await item(b.chair.id)).toMatchObject({ totalQty: 98, damagedQty: 3, availableNow: 95, outQty: 0 });

    const dmg = (await open(b.bookingId, { ...DAMAGE, lineId: b.lineId, qty: 3 }).expect(201)).body;
    await as(vendorToken).post(`/v1/partner/damage-reports/${dmg.id}/charge`, {}).expect(201);
    const miss = (await open(b.bookingId, { kind: 'missing', category: 'not_returned', description: 'Two short', lineId: b.lineId, qty: 2 }).expect(201)).body;
    await as(vendorToken).post(`/v1/partner/damage-reports/${miss.id}/charge`, {}).expect(201);

    // Raising the money moved no stock.
    expect(await item(b.chair.id)).toMatchObject({ totalQty: 98, damagedQty: 3, availableNow: 95 });

    await as(vendorToken).post(`/v1/partner/damage-reports/${dmg.id}/repair`, { status: 'repaired', expensePaise: 30_000 }).expect(200);
    expect(await item(b.chair.id)).toMatchObject({ totalQty: 98, damagedQty: 0, availableNow: 98 });
    await consistent();
  });
});
