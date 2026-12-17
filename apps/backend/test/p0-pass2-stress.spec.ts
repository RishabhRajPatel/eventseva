// P0 pass 2, part B: the four fixes under sustained concurrent load, with the database's
// invariants checked after every single scenario.
//
// `p0-pass2.spec.ts` proves each race one at a time. This file does the opposite: it runs the same
// flows harder and in combination — a settings save landing in the middle of a booking burst, stock
// being cut while holds are taken, several checkouts paying and being captured at once — and then
// asks the database whether anything inconsistent survived. The per-scenario assertions say what
// should have happened; `violations()` in the afterEach says that nothing *else* broke, including
// things the scenario was not looking for.
//
// Connections are checked the same way. A transaction that is rolled back but whose client is never
// released shows up in `pg_stat_activity` as `idle in transaction`, holding every lock it took, and
// no amount of asserting on HTTP status codes would notice.
import { todayIst } from '../src/bookings/booking.rules';
import { BookingsService } from '../src/bookings/bookings.service';
import { SettingsService } from '../src/admin/settings.service';
import { AppConfig, CONFIG } from '../src/config';
import { FakeGateway, PAYMENT_GATEWAY } from '../src/payments/gateway';
import { createTestApp, TestApp } from './helpers';
import { connections, deadlocks, INVARIANT_COUNT, settledConnections, violations } from './p0-invariants';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(20);
const NEXT = inDays(21);

const PHONES = Array.from({ length: 16 }, (_, i) => `98${String(10_000_000 + i).padStart(8, '0')}`);
const VENDOR_PHONE = '9899999999';

/** Every HTTP request this file makes — setup included — so the report states the load rather than guessing at it. */
const tally = { requests: 0, scenarios: 0 };

interface SettingsRow {
  advance_percent: number;
  commission_percent: number;
  cash_dues_limit_paise: number;
  cancellation: unknown;
  platform_name: string;
  platform_address: string | null;
  platform_gstin: string | null;
}

describe('P0 pass 2 — stress and database consistency', () => {
  let t: TestApp;
  let bookings: BookingsService;
  let settings: SettingsService;
  let gateway: FakeGateway;
  let cityId: number;
  let deadlocksAtStart = 0;
  /** A real listening socket, so a request can be aborted mid-flight the way a phone does. */
  let baseUrl = '';
  /**
   * `platform_settings` is one row that `t.reset()` does not truncate, and B2 saves over it. Left
   * behind, a 45% advance becomes every later suite's advance — which is exactly the "anything a
   * test changes outside the tables t.reset() truncates has to be restored" rule in AGENTS.md.
   */
  let settingsRow: SettingsRow;

  beforeAll(async () => {
    t = await createTestApp();
    bookings = t.app.get(BookingsService);
    settings = t.app.get(SettingsService);
    gateway = t.app.get(PAYMENT_GATEWAY);
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
    settingsRow = (await t.db.one<SettingsRow>(t.db,
      `SELECT advance_percent, commission_percent, cash_dues_limit_paise, cancellation,
              platform_name, platform_address, platform_gstin FROM platform_settings WHERE id = 1`))!;
    const server = t.app.getHttpServer() as import('node:http').Server;
    if (!server.listening) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  });
  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log(`STRESS TOTALS: ${tally.scenarios} scenarios, ${tally.requests} HTTP requests (setup + bursts), ${INVARIANT_COUNT} invariants checked after each`);
    await t.app.close();
  });

  beforeEach(async () => {
    await t.reset();
    gateway.refunds.length = 0;
    gateway.captured.clear();
    deadlocksAtStart = await deadlocks(t.db);
    tally.scenarios++;
  });

  // Every scenario ends the same way: nothing inconsistent in the database, no deadlock, and no
  // connection left holding a transaction open.
  afterEach(async () => {
    // Put the settings back before anything else, so a failure below still leaves the shared row
    // as this suite found it.
    await t.db.query(
      `UPDATE platform_settings SET advance_percent = $1, commission_percent = $2, cash_dues_limit_paise = $3,
              cancellation = $4, platform_name = $5, platform_address = $6, platform_gstin = $7,
              updated_at = now(), updated_by = NULL WHERE id = 1`,
      [settingsRow.advance_percent, settingsRow.commission_percent, settingsRow.cash_dues_limit_paise,
        JSON.stringify(settingsRow.cancellation), settingsRow.platform_name, settingsRow.platform_address, settingsRow.platform_gstin],
    );
    settings.invalidate();

    const broken = await violations(t.db);
    expect(broken.map((v) => `${v.rule} (${v.rows.length} row(s): ${JSON.stringify(v.rows.slice(0, 3))})`)).toEqual([]);
    expect(await deadlocks(t.db)).toBe(deadlocksAtStart);
    expect((await settledConnections(t.db)).idleInTransaction).toBe(0);
  });

  const as = (token: string) => ({
    get: (url: string) => { tally.requests++; return t.http().get(url).set('Authorization', `Bearer ${token}`); },
    post: (url: string, body: object = {}) => { tally.requests++; return t.http().post(url).set('Authorization', `Bearer ${token}`).send(body); },
    patch: (url: string, body: object = {}) => { tally.requests++; return t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body); },
  });

  const vendor = async (phone: string, slug: string) => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    const cat = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: `Vendor ${phone.slice(-3)}`, categoryId: cat, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.4358, lng = 81.8463 WHERE id = $1`, [id]);
    return { token, id: id as string };
  };

  const customer = async (phone: string) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', {
      title: 'Shaadi', eventType: 'wedding', eventDate: DAY, cityId, venueAddress: 'Civil Lines', venueLat: 25.45, venueLng: 81.85,
    }).expect(201)).body;
    return { token, eventId: event.id as string };
  };
  const customers = (n: number) => Promise.all(PHONES.slice(0, n).map(customer));

  /** A tent vendor with one rental item. The item's stock is the thing most of these races contend for. */
  const tentVendor = async (totalQty: number) => {
    const v = await vendor(VENDOR_PHONE, 'tent');
    const furniture = ((await as(v.token).get('/v1/partner/item-categories').expect(200)).body.items as { id: string; key: string }[])
      .find((c) => c.key === 'furniture')!.id;
    const item = (await as(v.token).post('/v1/partner/inventory', {
      name: 'Plastic chair', categoryId: furniture, unit: 'piece', rentPaise: 1_000, totalQty, depositPaise: 500, damagePaise: 30_000, minQty: 1,
    }).expect(201)).body;
    const serviceId = (await t.db.one(t.db, `SELECT id FROM services WHERE vendor_id = $1 AND booking_type = 'rental'`, [v.id]))!.id as string;
    return { ...v, item, serviceId };
  };

  const rental = (eventId: string, serviceId: string, itemId: string, qty: number) =>
    ({ eventId, serviceId, startsAt: at(DAY, '10:00'), endsAt: at(NEXT, '10:00'), lines: [{ itemId, qty }] });

  const itemHeld = async (itemId: string) =>
    (await t.db.one<{ n: number }>(t.db,
      `SELECT COALESCE(sum(qty), 0)::int AS n FROM capacity_holds
        WHERE pool_key = $1 AND (status = 'active' OR (status = 'hold' AND expires_at > now()))`, [`item:${itemId}`]))!.n;
  const countRows = async (sql: string, params: unknown[] = []) =>
    (await t.db.one<{ n: number }>(t.db, `SELECT count(*)::int AS n FROM (${sql}) x`, params))!.n;
  const ok = (rs: { status: number }[], code = 201) => rs.filter((r) => r.status === code).length;
  const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).sort((a, b) => a - b);

  const capturedHook = (orderId: string, paymentId: string, amount: number, eventId: string) => {
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, status: 'captured' } } } });
    tally.requests++;
    return t.http().post('/v1/payments/webhook').set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', FakeGateway.signWebhook(body)).set('X-Razorpay-Event-Id', eventId).send(body);
  };

  // ============================================================
  // B1. Cold cache at the default pool width
  // ============================================================

  it('B1: sixteen bookings at once on a cold settings cache, pool of ten', async () => {
    expect(t.app.get<AppConfig>(CONFIG).dbPoolMax).toBe(10);
    const v = await tentVendor(2_000);
    const people = await customers(16);

    // The state after a deploy, after an admin saves the settings, or simply 30 seconds after the
    // last read — all three empty this cache, and all three happen in production.
    settings.invalidate();
    const results = await Promise.all(people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 10))));

    // Sixteen requests, ten connections: they queue, and every one of them is answered.
    expect(statuses(results)).toEqual(Array(16).fill(201));
    expect(await countRows(`SELECT 1 FROM bookings WHERE status = 'requested'`)).toBe(16);
    expect(await itemHeld(v.item.id)).toBe(160);
    expect(results.some((r) => r.status === 500)).toBe(false);
  }, 180_000);

  it('B1b: the same burst repeated with the cache emptied between each round', async () => {
    const v = await tentVendor(5_000);
    const people = await customers(12);
    for (let round = 0; round < 3; round++) {
      settings.invalidate();
      const results = await Promise.all(people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 5))));
      expect(statuses(results)).toEqual(Array(12).fill(201));
    }
    expect(await countRows(`SELECT 1 FROM bookings WHERE status = 'requested'`)).toBe(36);
    expect(await itemHeld(v.item.id)).toBe(180);
  }, 240_000);

  // ============================================================
  // B2. Settings changing while bookings are being priced
  // ============================================================

  it('B2: an admin saving the settings in the middle of a booking burst', async () => {
    const v = await tentVendor(5_000);
    const people = await customers(12);
    const admin = await t.adminLogin('super');
    const saveSettings = (advancePercent: number) => {
      tally.requests++;
      return t.http().patch('/v1/admin/settings').set('Authorization', `Bearer ${admin}`).send({ advancePercent, commissionPercent: 5 });
    };

    // The save commits, invalidates every server's cache, and the bookings behind it must now read
    // through their own transaction rather than reaching into the pool for a second connection.
    const results = await Promise.all([
      ...people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 5))),
      saveSettings(40),
    ]);
    const booked = results.slice(0, people.length);

    expect(statuses(booked)).toEqual(Array(12).fill(201));
    expect(results[results.length - 1].status).toBe(200);
    // Each booking took one of the two percentages that were in force, never a mixture: the advance
    // is a whole percentage of its own total.
    const rows = (await t.db.query<{ amount_paise: number; advance_paise: number; commission_paise: number }>(
      'SELECT amount_paise, advance_paise, commission_paise FROM bookings')).rows;
    expect(rows).toHaveLength(12);
    for (const r of rows) {
      const pct = (r.advance_paise * 100) / r.amount_paise;
      expect([25, 40]).toContain(Math.round(pct));
      expect(r.commission_paise).toBeLessThanOrEqual(r.advance_paise);
    }
  }, 240_000);

  it('B2b: repeated settings saves racing a continuous stream of bookings', async () => {
    const v = await tentVendor(5_000);
    const people = await customers(8);
    const admin = await t.adminLogin('super');
    const save = (advancePercent: number) => {
      tally.requests++;
      return t.http().patch('/v1/admin/settings').set('Authorization', `Bearer ${admin}`).send({ advancePercent, commissionPercent: 5 });
    };

    for (const pct of [30, 35, 45]) {
      const results = await Promise.all([
        ...people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 3))),
        save(pct),
      ]);
      expect(results.filter((r) => r.status >= 500)).toEqual([]);
      expect(ok(results.slice(0, people.length))).toBe(8);
    }
    expect(await countRows(`SELECT 1 FROM bookings WHERE status = 'requested'`)).toBe(24);
  }, 240_000);

  // ============================================================
  // B3. Stock being cut while holds are taken
  // ============================================================

  it('B3: eight bookings against one stock cut, ten rounds', async () => {
    for (let round = 0; round < 10; round++) {
      await t.reset();
      const v = await tentVendor(20);
      const people = await customers(8);
      const asked = 5;

      const results = await Promise.all([
        ...people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, asked))),
        as(v.token).patch(`/v1/partner/inventory/${v.item.id}`, { totalQty: 5 }),
      ]);

      const item = (await t.db.one<{ total_qty: number; repair_qty: number }>(t.db, 'SELECT total_qty, repair_qty FROM inventory_items WHERE id = $1', [v.item.id]))!;
      const held = await itemHeld(v.item.id);
      // The invariant, stated plainly: the vendor can never owe more than they own.
      expect(held).toBeLessThanOrEqual(item.total_qty - item.repair_qty);
      // And the holds that exist are exactly the ones that answered 201 — no stranded rows.
      expect(held).toBe(ok(results.slice(0, people.length)) * asked);
      expect(results.filter((r) => r.status >= 500)).toEqual([]);
    }
  }, 600_000);

  // ============================================================
  // B4. Parallel checkout and capture
  // ============================================================

  it('B4: three carts paying and being captured at the same moment', async () => {
    const v = await tentVendor(2_000);
    const people = await customers(3);
    const carts: { id: string; bookings: { id: string }[] }[] = [];
    for (const c of people) {
      const items = [rental(c.eventId, v.serviceId, v.item.id, 10), rental(c.eventId, v.serviceId, v.item.id, 7)];
      const checkout = (await as(c.token).post('/v1/checkouts', { items }).expect(201)).body;
      for (const b of checkout.bookings) await as(v.token).post(`/v1/partner/bookings/${b.id}/accept`).expect(200);
      carts.push(checkout);
    }
    const orders = await Promise.all(carts.map((cart, i) => as(people[i].token).post(`/v1/checkouts/${cart.id}/pay`).expect(200)));

    // Every cart re-opened twice while its capture lands: the lock-order cycle, three times over.
    const results = await Promise.all(carts.flatMap((cart, i) => [
      as(people[i].token).post(`/v1/checkouts/${cart.id}/pay`),
      as(people[i].token).post(`/v1/checkouts/${cart.id}/pay`),
      capturedHook(orders[i].body.orderId, `pay_cart_${i}`, orders[i].body.amountPaise, `evt_cart_${i}`),
    ]));

    expect(results.filter((r) => r.status >= 500)).toEqual([]);
    expect(await countRows(`SELECT 1 FROM payment_orders WHERE status = 'paid'`)).toBe(3);
    for (const cart of carts) {
      for (const b of cart.bookings) {
        expect(await countRows(`SELECT 1 FROM payments WHERE booking_id = $1 AND status = 'paid'`, [b.id])).toBe(1);
        expect((await t.db.one<{ status: string }>(t.db, 'SELECT status FROM bookings WHERE id = $1', [b.id]))!.status).toBe('confirmed');
      }
    }
  }, 240_000);

  // ============================================================
  // B5. A rental request retried after the client gave up waiting
  // ============================================================

  it('B5: the client never hears back, then retries with the same key', async () => {
    const v = await tentVendor(100);
    const c = (await customers(1))[0];
    const body = rental(c.eventId, v.serviceId, v.item.id, 25);
    const key = 'rent-timeout-retry-1';
    const send = (signal?: AbortSignal) => {
      tally.requests++;
      return fetch(`${baseUrl}/v1/engine-bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.token}`, 'Idempotency-Key': key },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    };

    // Hanging up after a fixed delay proves nothing: too early and the server never saw the
    // request, so the "retry" is really the first booking and any key would pass. So the client
    // hangs up at the one moment that makes this a retry — once the booking is in the database,
    // and before its reply has been read. Nothing on the server cancels with the socket.
    const ctrl = new AbortController();
    const abandoned = send(ctrl.signal).then(() => 'answered' as const, () => 'hung up' as const);
    for (let i = 0; i < 100 && (await countRows('SELECT 1 FROM bookings')) === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    ctrl.abort();
    await abandoned; // whichever way it ended, the customer has no booking id

    const firstId = (await t.db.one<{ id: string }>(t.db, 'SELECT id FROM bookings'))!.id;
    expect(await itemHeld(v.item.id)).toBe(25);

    // The customer taps "Book" again, exactly as the website now does: same key, same body.
    const retry = await send();
    expect([200, 201]).toContain(retry.status);

    // The same booking came back — not a second order for another 25 chairs.
    expect((await retry.json() as { id: string }).id).toBe(firstId);
    expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    expect(await itemHeld(v.item.id)).toBe(25);
    expect(await countRows('SELECT 1 FROM booking_lines')).toBe(1);
  }, 180_000);

  it('B5b: four more impatient taps after that first unseen success still make one booking', async () => {
    const v = await tentVendor(100);
    const c = (await customers(1))[0];
    const body = rental(c.eventId, v.serviceId, v.item.id, 20);
    const key = 'rent-timeout-retry-2';
    const send = (signal?: AbortSignal) => {
      tally.requests++;
      return fetch(`${baseUrl}/v1/engine-bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.token}`, 'Idempotency-Key': key },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    };

    // The same guaranteed-unseen success as B5 …
    const ctrl = new AbortController();
    const abandoned = send(ctrl.signal).then(() => 'answered' as const, () => 'hung up' as const);
    for (let i = 0; i < 100 && (await countRows('SELECT 1 FROM bookings')) === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    ctrl.abort();
    await abandoned;
    const firstId = (await t.db.one<{ id: string }>(t.db, 'SELECT id FROM bookings'))!.id;

    // … then an impatient customer jabbing the button, four taps at once on top of it.
    const taps = await Promise.all(Array.from({ length: 4 }, () => send()));

    for (const tap of taps) {
      expect([200, 201]).toContain(tap.status);
      expect((await tap.json() as { id: string }).id).toBe(firstId);
    }
    expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    expect(await itemHeld(v.item.id)).toBe(20);
    expect(await countRows('SELECT 1 FROM booking_lines')).toBe(1);
  }, 180_000);

  // ============================================================
  // B6. Duplicate and delayed webhooks at volume
  // ============================================================

  it('B6: ten deliveries of one capture, plus a delayed eleventh after the booking expired', async () => {
    const v = await tentVendor(200);
    const [a, b] = await customers(2);
    const idA = (await as(a.token).post('/v1/engine-bookings', rental(a.eventId, v.serviceId, v.item.id, 40)).expect(201)).body.id;
    await as(v.token).post(`/v1/partner/bookings/${idA}/accept`).expect(200);
    const orderA = (await as(a.token).post(`/v1/bookings/${idA}/pay`).expect(200)).body;

    // Ten deliveries at once, each with its own provider event id, so nothing is skipped by the
    // webhook_events de-duplication and every one really reaches the booking.
    const hooks = await Promise.all(Array.from({ length: 10 }, (_, i) => capturedHook(orderA.orderId, 'pay_flood', orderA.amountPaise, `evt_flood_${i}`)));
    expect(statuses(hooks)).toEqual(Array(10).fill(200));
    expect(await countRows(`SELECT 1 FROM payments WHERE booking_id = $1 AND status = 'paid'`, [idA])).toBe(1);
    expect(await countRows(`SELECT 1 FROM notifications WHERE kind = 'booking_confirmed'`)).toBe(2);

    // A second booking that nobody paid for in time, whose capture turns up long after the sweep.
    const idB = (await as(b.token).post('/v1/engine-bookings', rental(b.eventId, v.serviceId, v.item.id, 40)).expect(201)).body.id;
    await as(v.token).post(`/v1/partner/bookings/${idB}/accept`).expect(200);
    const orderB = (await as(b.token).post(`/v1/bookings/${idB}/pay`).expect(200)).body;
    await t.db.query(`UPDATE bookings SET pay_by = now() - interval '1 minute' WHERE id = $1`, [idB]);
    await bookings.sweep();
    expect((await t.db.one<{ status: string }>(t.db, 'SELECT status FROM bookings WHERE id = $1', [idB]))!.status).toBe('expired');

    await capturedHook(orderB.orderId, 'pay_delayed', orderB.amountPaise, 'evt_delayed').expect(200);
    expect((await t.db.one<{ status: string }>(t.db, 'SELECT status FROM bookings WHERE id = $1', [idB]))!.status).toBe('expired');
    expect(gateway.refunds).toEqual([{ paymentId: 'pay_delayed', amountPaise: orderB.amountPaise }]);
    expect(await itemHeld(v.item.id)).toBe(40); // only the confirmed booking still holds stock
  }, 240_000);

  // ============================================================
  // B7. Expiry, cancellation and capture all at once
  // ============================================================

  it('B7: sweep, cancellation and capture racing on the same booking, six rounds', async () => {
    for (let round = 0; round < 6; round++) {
      await t.reset();
      gateway.refunds.length = 0;
      const v = await tentVendor(100);
      const c = (await customers(1))[0];
      const id = (await as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 100)).expect(201)).body.id;
      await as(v.token).post(`/v1/partner/bookings/${id}/accept`).expect(200);
      const order = (await as(c.token).post(`/v1/bookings/${id}/pay`).expect(200)).body;
      await t.db.query(`UPDATE bookings SET pay_by = now() - interval '1 second' WHERE id = $1`, [id]);

      const [cancel, hook] = await Promise.all([
        as(c.token).post(`/v1/bookings/${id}/cancel`, { reason: 'Changed my mind' }),
        capturedHook(order.orderId, `pay_three_${round}`, order.amountPaise, `evt_three_${round}`),
        bookings.sweep(),
      ]);

      expect(hook.status).toBe(200);
      expect([200, 409]).toContain(cancel.status);
      const status = (await t.db.one<{ status: string }>(t.db, 'SELECT status FROM bookings WHERE id = $1', [id]))!.status;
      // Whoever got there first, the booking is closed and the stock is back.
      expect(['expired', 'cancelled_by_customer']).toContain(status);
      expect(await itemHeld(v.item.id)).toBe(0);
      // The money was taken once, and came back; never taken without coming back.
      const taken = await countRows(`SELECT 1 FROM payments WHERE booking_id = $1 AND type <> 'refund' AND status IN ('paid','refunded')`, [id]);
      expect(taken).toBe(1);
      expect(gateway.refunds.reduce((s, r) => s + r.amountPaise, 0)).toBe(order.amountPaise);
    }
  }, 600_000);

  // ============================================================
  // Rollback and connection release
  // ============================================================

  it('a cart whose last line is unavailable books nothing and leaves nothing behind', async () => {
    const v = await tentVendor(100);
    const c = (await customers(1))[0];
    const before = await connections(t.db);

    // The first line fits, the second cannot: the whole checkout must roll back.
    const res = await as(c.token).post('/v1/checkouts', {
      items: [rental(c.eventId, v.serviceId, v.item.id, 60), rental(c.eventId, v.serviceId, v.item.id, 60)],
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_AVAILABLE');
    expect(res.body.error.itemIndex).toBe(1);
    // Nothing from the line that did fit survived the rollback.
    expect(await countRows('SELECT 1 FROM checkouts')).toBe(0);
    expect(await countRows('SELECT 1 FROM bookings')).toBe(0);
    expect(await countRows('SELECT 1 FROM booking_lines')).toBe(0);
    expect(await countRows('SELECT 1 FROM capacity_holds')).toBe(0);
    expect(await itemHeld(v.item.id)).toBe(0);
    // And the connection it used went back to the pool rather than sitting on an open transaction.
    const after = await settledConnections(t.db);
    expect(after.idleInTransaction).toBe(0);
    expect(after.total).toBeLessThanOrEqual(before.total + 1);
  }, 180_000);

  it('a burst of rolled-back bookings returns every connection to the pool', async () => {
    const v = await tentVendor(10);
    const people = await customers(12);
    const before = await connections(t.db);

    // Twelve requests for ten units: most of them fail inside the transaction, after it has already
    // written the booking row and its lines. Each one must roll all of that back and let go.
    const results = await Promise.all(people.map((c) => as(c.token).post('/v1/engine-bookings', rental(c.eventId, v.serviceId, v.item.id, 10))));

    expect(ok(results)).toBe(1);
    expect(results.filter((r) => r.status >= 500)).toEqual([]);
    expect(await countRows('SELECT 1 FROM bookings')).toBe(1);
    expect(await countRows('SELECT 1 FROM booking_lines')).toBe(1);
    expect(await itemHeld(v.item.id)).toBe(10);

    const after = await settledConnections(t.db);
    expect(after.idleInTransaction).toBe(0);
    // The pool is capped at DB_POOL_MAX; a leak would show as it growing past that and staying.
    expect(after.total).toBeLessThanOrEqual(t.app.get<AppConfig>(CONFIG).dbPoolMax + 2);
    expect(after.total).toBeLessThanOrEqual(before.total + t.app.get<AppConfig>(CONFIG).dbPoolMax);
  }, 180_000);
});
