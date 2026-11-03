// One backend, two front ends. The Android apps and the website are both thin clients over these
// routes, so "does the website agree with the app" is really "does each of them see what the other
// one did" — which is what this spec checks, end to end, over a real database.
//
// There is no web-specific API: every call below is one the apps already make. That is the point.
// The website's only differences are where it keeps its tokens (httpOnly cookies, see
// apps/web/src/lib/server/tokens.ts) and that it logs in with `deviceName: 'Website'`.
import { todayIst } from '../src/bookings/booking.rules';
import { createTestApp, TestApp } from './helpers';

const inDays = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const DAY = inDays(20);

describe('the app and the website over one backend', () => {
  let t: TestApp;
  let cityId: number;
  beforeAll(async () => {
    t = await createTestApp();
    cityId = (await t.db.one(t.db, `SELECT id FROM cities WHERE name = 'Prayagraj'`)).id;
  });
  afterAll(() => t.app.close());
  beforeEach(() => t.reset());

  const as = (token: string) => ({
    get: (url: string) => t.http().get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string, body: object = {}) => t.http().post(url).set('Authorization', `Bearer ${token}`).send(body),
    patch: (url: string, body: object = {}) => t.http().patch(url).set('Authorization', `Bearer ${token}`).send(body),
  });

  /** A vendor working from the Partner app. */
  const vendor = async (phone: string, slug: string) => {
    const token = (await t.login(phone, 'partner')).body.accessToken;
    const categoryId = (await t.db.one(t.db, `SELECT id FROM categories WHERE slug = $1`, [slug])).id;
    const id = (await as(token).post('/v1/partner/vendor', { businessName: `Vendor ${phone.slice(-3)}`, categoryId, cityId, area: 'Civil Lines' }).expect(201)).body.id;
    await t.db.query(`UPDATE vendors SET status = 'approved', approved_at = now(), lat = 25.44, lng = 81.84 WHERE id = $1`, [id]);
    return { token, id: id as string };
  };

  const customer = async (phone: string, day = DAY) => {
    const token = (await t.login(phone)).body.accessToken;
    const event = (await as(token).post('/v1/events', { title: 'Wedding', eventType: 'wedding', eventDate: day, cityId }).expect(201)).body;
    return { token, eventId: event.id as string };
  };

  interface Question {
    key: string;
    type: string;
    required?: boolean;
    min?: number;
    options?: { value: string }[];
  }

  /**
   * Answers every question the service says is required, whatever they are. The booking form does
   * the same: it has no list of questions of its own, only what the service publishes — which is
   * why a vendor adding a question needs no change to the website or to this test.
   */
  const answersFor = (questions: Question[] = []): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const q of questions.filter((q) => q.required)) {
      if (q.type === 'select') out[q.key] = q.options?.[0]?.value;
      else if (q.type === 'multiselect') out[q.key] = q.options?.slice(0, 1).map((o) => o.value);
      else if (q.type === 'boolean') out[q.key] = true;
      else if (q.type === 'number') out[q.key] = q.min ?? 1;
      else if (q.type === 'date') out[q.key] = DAY;
      else if (q.type === 'time') out[q.key] = '18:00';
      else out[q.key] = 'From the website';
    }
    return out;
  };

  /**
   * What the website's booking form does: ask the catalogue, answer what the service asks, ask for
   * a price, then book that exact price with an idempotency key (see
   * apps/web/src/app/book/[vendorId]/[serviceId]/BookView.tsx).
   */
  const bookLikeTheWebsite = async (token: string, vendorId: string, eventId: string, extra: object = {}, key = `web-${Math.random().toString(36).slice(2, 12)}`) => {
    const service = (await t.http().get(`/v1/vendors/${vendorId}/engine-services`).expect(200)).body.items[0];
    const request = { eventId, serviceId: service.id, startsAt: at(DAY, '19:00'), endsAt: at(DAY, '23:00'), answers: answersFor(service.questions), ...extra };
    const quote = (await as(token).post('/v1/quotes', request).expect(200)).body;
    const res = await as(token)
      .post('/v1/engine-bookings', { ...request, expectedTotalPaise: quote.totalPaise })
      .set('Idempotency-Key', key);
    return { service, quote, res, request, key };
  };

  it('a service the vendor adds from the Partner app is bookable on the website straight away', async () => {
    const dj = await vendor('9811111111', 'dj');
    // The vendor is on their phone.
    const created = (await as(dj.token)
      .post('/v1/partner/engine-services', { title: 'DJ night', description: 'Sound and lights', pricing: { model: 'hourly', ratePaise: 300_000 } })
      .expect(201)).body;

    // The website reads the same public catalogue the app does — no login, no second copy.
    const listed = (await t.http().get(`/v1/vendors/${dj.id}/engine-services`).expect(200)).body.items;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: created.id, title: 'DJ night', bookingType: 'time_window' });
    expect(listed[0].pricing.ratePaise).toBe(300_000);
    // And the vendor card the website's search page draws comes from the same row.
    const card = (await t.http().get('/v1/vendors').expect(200)).body.items.find((v: { id: string }) => v.id === dj.id);
    expect(card).toBeTruthy();

    const c = await customer('9833333333');
    const { quote, res } = await bookLikeTheWebsite(c.token, dj.id, c.eventId);
    expect(quote.subtotalPaise).toBe(4 * 300_000);
    expect(res.status).toBe(201);
  });

  it('a price changed on one platform applies to the next booking and never to one already made', async () => {
    const dj = await vendor('9811111112', 'dj');
    const service = (await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201)).body;

    const c = await customer('9833333334');
    const first = await bookLikeTheWebsite(c.token, dj.id, c.eventId);
    expect(first.res.status).toBe(201);
    const bookedPaise = (await as(c.token).get(`/v1/bookings/${first.res.body.id}`).expect(200)).body.amountPaise;

    // The vendor raises the rate from the Partner app.
    await as(dj.token).patch(`/v1/partner/engine-services/${service.id}`, { pricing: { model: 'hourly', ratePaise: 400_000 } }).expect(200);

    // The booking that exists keeps the price it was made at …
    expect((await as(c.token).get(`/v1/bookings/${first.res.body.id}`).expect(200)).body.amountPaise).toBe(bookedPaise);
    // … and the website quotes the new one for anything booked from now on. (A different window,
    // because the booking above is holding the DJ's team for the evening.)
    const next = await customer('9833333335');
    const second = await bookLikeTheWebsite(next.token, dj.id, next.eventId, { startsAt: at(DAY, '09:00'), endsAt: at(DAY, '13:00') });
    expect(second.quote.subtotalPaise).toBe(4 * 400_000);
  });

  it('a total that changed between the quote and the booking is refused, not charged', async () => {
    const dj = await vendor('9811111113', 'dj');
    const service = (await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201)).body;
    const c = await customer('9833333336');

    // The website has shown a price and the customer has agreed to it.
    const published = (await t.http().get(`/v1/vendors/${dj.id}/engine-services`).expect(200)).body.items[0];
    const request = {
      eventId: c.eventId,
      serviceId: service.id,
      startsAt: at(DAY, '19:00'),
      endsAt: at(DAY, '23:00'),
      answers: answersFor(published.questions),
    };
    const shown = (await as(c.token).post('/v1/quotes', request).expect(200)).body.totalPaise;

    // The vendor edits the price from their phone in the meantime.
    await as(dj.token).patch(`/v1/partner/engine-services/${service.id}`, { pricing: { model: 'hourly', ratePaise: 500_000 } }).expect(200);

    const refused = await as(c.token).post('/v1/engine-bookings', { ...request, expectedTotalPaise: shown }).set('Idempotency-Key', 'web-price-changed');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('PRICE_CHANGED');
    expect(await t.db.one(t.db, 'SELECT count(*)::int AS n FROM bookings')).toMatchObject({ n: 0 });
  });

  it('booked on the website, accepted in the Partner app: both sides see the same booking move', async () => {
    const dj = await vendor('9811111114', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);
    const c = await customer('9833333337');

    const { res } = await bookLikeTheWebsite(c.token, dj.id, c.eventId);
    const bookingId = res.body.id;
    expect((await as(c.token).get(`/v1/bookings/${bookingId}`).expect(200)).body.status).toBe('requested');

    // The vendor sees it in the Partner app and accepts there.
    const inbox = (await as(dj.token).get('/v1/partner/bookings').expect(200)).body.items;
    expect(inbox.map((b: { id: string }) => b.id)).toContain(bookingId);
    await as(dj.token).post(`/v1/partner/bookings/${bookingId}/accept`).expect(200);

    // The website, reading the same route the app reads, sees the change and what is now owed.
    const seen = (await as(c.token).get(`/v1/bookings/${bookingId}`).expect(200)).body;
    expect(seen.status).toBe('accepted');
    expect(seen.payBy).toBeTruthy();
    const money = (await as(c.token).get(`/v1/bookings/${bookingId}/money`).expect(200)).body;
    expect(money.paymentState).toBe('awaiting_payment');
  });

  it('one login on the phone and one on the website are the same account, with the same bookings', async () => {
    const dj = await vendor('9811111115', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);

    // The same phone number, logged in twice: the website is the customer app's other front door.
    const app = await customer('9833333338');
    const web = (await t.login('9833333338')).body;
    expect(web.user.id).toBe((await as(app.token).get('/v1/me').expect(200)).body.id);
    expect(web.accessToken).not.toBe(app.token);

    // Booked from the website …
    const { res } = await bookLikeTheWebsite(web.accessToken, dj.id, app.eventId);
    expect(res.status).toBe(201);
    // … and there in the app, because there is only one list.
    const fromApp = (await as(app.token).get('/v1/bookings').expect(200)).body.items;
    expect(fromApp.map((b: { id: string }) => b.id)).toContain(res.body.id);

    // And not in anyone else's.
    const stranger = await customer('9844444444');
    expect((await as(stranger.token).get('/v1/bookings').expect(200)).body.items).toHaveLength(0);
    await as(stranger.token).get(`/v1/bookings/${res.body.id}`).expect(404);
  });

  it('the website retrying a request books once, not twice', async () => {
    const dj = await vendor('9811111116', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);
    const c = await customer('9833333339');

    // A flaky connection: the browser sends the same request again with the same key.
    const first = await bookLikeTheWebsite(c.token, dj.id, c.eventId, {}, 'web-retry-key');
    expect(first.res.status).toBe(201);
    const again = await as(c.token)
      .post('/v1/engine-bookings', { ...first.request, expectedTotalPaise: first.quote.totalPaise })
      .set('Idempotency-Key', 'web-retry-key');
    expect(again.body.id).toBe(first.res.body.id);
    expect(await t.db.one(t.db, 'SELECT count(*)::int AS n FROM bookings')).toMatchObject({ n: 1 });
  });

  it('two customers cannot hold the same vendor at the same hours, whichever platform they come from', async () => {
    // A DJ has one team unless they say otherwise, so one booking at a time: the hold is taken in
    // the database, not in either client, which is why the race below has only one winner.
    const dj = await vendor('9811111117', 'dj');
    const service = (await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201)).body;
    const published = (await t.http().get(`/v1/vendors/${dj.id}/engine-services`).expect(200)).body.items[0];
    const line = { serviceId: service.id, startsAt: at(DAY, '17:00'), endsAt: at(DAY, '21:00'), answers: answersFor(published.questions) };

    const onPhone = await customer('9855555551');
    const onWeb = await customer('9855555552');

    // Both ask at the same moment, one from each platform.
    const [a, b] = await Promise.all([
      as(onPhone.token).post('/v1/engine-bookings', { ...line, eventId: onPhone.eventId }).set('Idempotency-Key', 'app-dj-1'),
      as(onWeb.token).post('/v1/engine-bookings', { ...line, eventId: onWeb.eventId }).set('Idempotency-Key', 'web-dj-1'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe('NOT_AVAILABLE');
    expect(await t.db.one(t.db, 'SELECT count(*)::int AS n FROM bookings')).toMatchObject({ n: 1 });
  });

  it('a cart sent from the website books every line or none, and pays them in one order', async () => {
    const dj = await vendor('9811111118', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);
    const decor = await vendor('9811111119', 'decor');
    await as(decor.token).post('/v1/partner/engine-services', { title: 'Stage decor', pricing: { model: 'fixed', ratePaise: 800_000 } }).expect(201);

    const c = await customer('9866666661');
    const djService = (await t.http().get(`/v1/vendors/${dj.id}/engine-services`).expect(200)).body.items[0];
    const decorService = (await t.http().get(`/v1/vendors/${decor.id}/engine-services`).expect(200)).body.items[0];
    const items = [
      { eventId: c.eventId, serviceId: djService.id, startsAt: at(DAY, '19:00'), endsAt: at(DAY, '23:00'), answers: answersFor(djService.questions) },
      { eventId: c.eventId, serviceId: decorService.id, startsAt: at(DAY, '16:00'), endsAt: at(DAY, '22:00'), answers: answersFor(decorService.questions) },
    ];

    // The cart page prices the whole cart, then sends it with that total.
    const priced = (await as(c.token).post('/v1/checkouts/quote', { items }).expect(200)).body;
    expect(priced.items).toHaveLength(2);
    const checkout = (await as(c.token).post('/v1/checkouts', { items, expectedTotalPaise: priced.totalPaise }).set('Idempotency-Key', 'web-cart-1').expect(201)).body;
    expect(checkout.bookings).toHaveLength(2);

    // Nothing is payable until a vendor accepts: a vendor saying no never needs a refund.
    expect((await as(c.token).get(`/v1/checkouts/${checkout.id}`).expect(200)).body.payableCount).toBe(0);

    // Both vendors accept, each from their own phone.
    for (const b of checkout.bookings) {
      const vendorToken = b.vendorId === dj.id ? dj.token : decor.token;
      await as(vendorToken).post(`/v1/partner/bookings/${b.id}/accept`).expect(200);
    }

    const payable = (await as(c.token).get(`/v1/checkouts/${checkout.id}`).expect(200)).body;
    expect(payable.payableCount).toBe(2);
    expect(payable.payableNowPaise).toBeGreaterThan(0);

    // One payment for both, then nothing left to pay — a second attempt is refused rather than
    // taking the money twice.
    const paid = (await as(c.token).post(`/v1/checkouts/${checkout.id}/pay/dev`).expect(200)).body;
    expect(paid.bookings.every((b: { status: string }) => b.status === 'confirmed')).toBe(true);
    expect((await as(c.token).post(`/v1/checkouts/${checkout.id}/pay/dev`)).status).toBe(409);
    expect(await t.db.one(t.db, `SELECT count(*)::int AS n FROM payments WHERE status = 'paid'`)).toMatchObject({ n: 2 });
  });

  it('a vendor configures a service from the dashboard and a customer books it on the website', async () => {
    // The dashboard calls the same `/v1/partner/*` routes the Partner app does; what differs is
    // only where its token is kept. So this is the whole of §3: plans, price rules, the vendor's
    // own questions and event types, set once and honoured by a booking made from the other side.
    const dj = await vendor('9811111121', 'dj');
    const created = (await as(dj.token)
      .post('/v1/partner/engine-services', {
        title: 'DJ with lights',
        pricing: {
          model: 'hourly',
          ratePaise: 300_000,
          adjustments: [{ label: { en: 'Weekend', hi: 'सप्ताहांत' }, days: [0, 6], percent: 20 }],
        },
        plans: [
          { id: 'per_hour', name: { en: 'Per hour', hi: 'प्रति घंटा' }, pricing: { model: 'hourly', ratePaise: 300_000 } },
          { id: 'full_night', name: { en: 'Full night', hi: 'पूरी रात' }, pricing: { model: 'fixed', ratePaise: 2_000_000 }, rules: { minDurationMin: 360 } },
        ],
        questions: [{ key: 'song_list', label: { en: 'Song requests', hi: 'गानों की फ़रमाइश' }, type: 'text', required: true }],
        eventTypes: ['wedding'],
      })
      .expect(201)).body;
    expect(created.plans.map((p: { id: string }) => p.id)).toEqual(['per_hour', 'full_night']);

    // The website reads it from the public catalogue, with everything the booking form needs.
    const published = (await t.http().get(`/v1/vendors/${dj.id}/engine-services`).expect(200)).body.items[0];
    expect(published.plans).toHaveLength(2);
    expect(published.questions.some((q: { key: string }) => q.key === 'song_list')).toBe(true);
    expect(published.eventTypes).toEqual(['wedding']);

    const c = await customer('9833333340');
    const request = {
      eventId: c.eventId,
      serviceId: created.id,
      startsAt: at(DAY, '19:00'),
      endsAt: at(DAY, '23:00'),
      planId: 'per_hour',
      answers: { ...answersFor(published.questions), song_list: 'Mehndi hai rachne wali' },
    };
    const quote = (await as(c.token).post('/v1/quotes', request).expect(200)).body;
    const booked = await as(c.token).post('/v1/engine-bookings', { ...request, expectedTotalPaise: quote.totalPaise }).set('Idempotency-Key', 'web-configured');
    expect(booked.status).toBe(201);

    // The booking keeps the plan it was made on and the answer as it was asked for.
    const snapshot = (await t.db.one<{ snapshot: { plan: { id: string } } }>(t.db, 'SELECT snapshot FROM bookings WHERE id = $1', [booked.body.id]))!.snapshot;
    expect(snapshot.plan.id).toBe('per_hour');
    expect((await as(dj.token).get(`/v1/partner/bookings/${booked.body.id}`).expect(200)).body.answers.song_list).toBe('Mehndi hai rachne wali');

    // A service offered only for weddings is refused for anything else, whichever side asks.
    const birthday = (await as(c.token).post('/v1/events', { title: 'Birthday', eventType: 'birthday', eventDate: DAY, cityId }).expect(201)).body;
    const wrongEvent = await as(c.token).post('/v1/quotes', { ...request, eventId: birthday.id, startsAt: at(DAY, '09:00'), endsAt: at(DAY, '13:00') });
    expect(wrongEvent.body.error.code).toBe('EVENT_TYPE_NOT_SERVED');
  });

  it('running a business needs a vendor login; booking things does not', async () => {
    // The guard is one-way, on purpose. A customer login must never reach a vendor's routes. The
    // other direction is not a privilege: a vendor is also a person who books things, and the
    // account is the same one either way, so a partner token on a customer route is fine.
    //
    // What this means for a browser is that the dashboard keeps its own session rather than
    // sharing one — logging in to the dashboard must not end the customer's own login, and only a
    // partner-scoped token opens the vendor routes at all.
    const dj = await vendor('9811111122', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);
    const c = await customer('9833333341');

    // A customer token on a vendor route: refused, by code, in both front ends.
    const asCustomer = await as(c.token).get('/v1/partner/bookings');
    expect(asCustomer.status).toBe(403);
    expect(asCustomer.body.error.code).toBe('PARTNER_APP_ONLY');

    // A vendor booking something for themselves is an ordinary customer action.
    await as(dj.token).post('/v1/events', { title: 'My own wedding', eventType: 'wedding', eventDate: DAY, cityId }).expect(201);

    // And one person logged in both ways holds two separate tokens — which is exactly what the
    // dashboard's own cookies are for.
    const alsoAVendor = await t.login('9833333341', 'partner');
    expect(alsoAVendor.body.accessToken).not.toBe(c.token);
    expect((await as(alsoAVendor.body.accessToken).get('/v1/partner/bookings')).status).toBe(200);
    // The customer token still works; logging in as a vendor did not end it.
    expect((await as(c.token).get('/v1/bookings')).status).toBe(200);
  });

  it('cancelling on the website uses the policy saved with the booking, worked out by the server', async () => {
    const dj = await vendor('9811111120', 'dj');
    await as(dj.token).post('/v1/partner/engine-services', { title: 'DJ', pricing: { model: 'hourly', ratePaise: 300_000 } }).expect(201);
    const c = await customer('9877777771');

    const { res } = await bookLikeTheWebsite(c.token, dj.id, c.eventId);
    const bookingId = res.body.id;
    await as(dj.token).post(`/v1/partner/bookings/${bookingId}/accept`).expect(200);
    await as(c.token).post(`/v1/bookings/${bookingId}/pay/dev`).expect(200);

    // The website shows the server's figure rather than working one out of its own.
    const preview = (await as(c.token).get(`/v1/bookings/${bookingId}/cancel-preview`).expect(200)).body;
    expect(preview.allowed).toBe(true);
    expect(preview.paidPaise).toBeGreaterThan(0);

    const cancelled = (await as(c.token).post(`/v1/bookings/${bookingId}/cancel`, { reason: 'Our dates changed' }).expect(200)).body;
    expect(cancelled.status).toBe('cancelled_by_customer');
    expect(cancelled.refundPaise).toBe(preview.refundPaise);
    // And the vendor sees it as cancelled in the Partner app.
    expect((await as(dj.token).get(`/v1/partner/bookings/${bookingId}`).expect(200)).body.status).toBe('cancelled_by_customer');
  });
});
