// Admin routes that are limited to particular roles, enforced on the server rather than by the
// panel's menu.
//
// `apps/admin/src/lib/roles.ts` decides which pages each role is offered and says of itself that
// the API "still enforces them (403 FORBIDDEN)". For `GET /v1/admin/overdue-returns` that was not
// true: the route carried no `@AdminRoles` at all, so every signed-in admin could call it directly
// while the panel showed the page only to support and finance. The rows carry the customer's name
// and phone number, so the gap was between what the product had decided and what the server
// checked, not merely a cosmetic one.
//
// These are the server's half of that decision. `apps/admin/src/lib/api-roles.test.ts` is the
// panel's half: it reads these guards out of the source and fails if the two drift apart.
//
// Every test here only reads, so the admins are made once rather than per test. That is also why
// there is no `beforeEach(t.reset)`: truncating `admin_users` between tests would throw away the
// very logins being used.
import { createTestApp, TestApp } from './helpers';

describe('admin role enforcement', () => {
  let t: TestApp;
  const token: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
    await t.reset();
    for (const role of ['super', 'verifier', 'support', 'finance']) token[role] = await t.adminLogin(role);
    // Signed in, but has not re-entered a 2FA code recently.
    token.supportNoStepUp = await t.adminLogin('support', 'support-nostepup@eventseva.test', false);
  });
  afterAll(async () => {
    // Five admins and their sessions would otherwise be left for whichever suite runs next.
    await t.reset();
    await t.app.close();
  });

  const get = (role: string, url: string) => t.http().get(url).set('Authorization', `Bearer ${token[role]}`);

  describe('GET /v1/admin/overdue-returns', () => {
    const URL = '/v1/admin/overdue-returns';

    it('support can read it', async () => {
      const res = await get('support', URL).expect(200);
      // The shape, not just the status: a 200 from some other handler would prove nothing.
      expect(res.body).toMatchObject({ items: expect.any(Array), heldPaise: expect.any(Number) });
    });

    it('finance can read it', async () => {
      const res = await get('finance', URL).expect(200);
      expect(res.body).toMatchObject({ items: expect.any(Array), heldPaise: expect.any(Number) });
    });

    it('a super admin can read it, as they can everything', async () => {
      await get('super', URL).expect(200);
    });

    it('a verifier cannot: they have no business with a customer\'s phone number', async () => {
      const res = await get('verifier', URL).expect(403);
      expect(res.body.error).toMatchObject({ code: 'FORBIDDEN' });
      // Nothing about the list leaks through the refusal.
      expect(JSON.stringify(res.body)).not.toContain('heldPaise');
    });

    it('no login at all is refused before the role is even considered', async () => {
      await t.http().get(URL).expect(401);
    });

    it('reading the list does not ask for a fresh 2FA code', async () => {
      // The route never had `@StepUp()` and must not gain one: step-up is for moving money and
      // reading bank details, not for opening a list. This admin has not re-entered a code.
      await get('supportNoStepUp', URL).expect(200);
    });
  });

  // The guard above is only meaningful if the roles it names still mean what they mean elsewhere,
  // so two neighbours are pinned here as well: widening `support` or `finance` wholesale would
  // turn these red alongside it.
  describe('its neighbours still divide the same way', () => {
    it('bookings: support and finance, not a verifier', async () => {
      await get('support', '/v1/admin/bookings').expect(200);
      await get('finance', '/v1/admin/bookings').expect(200);
      await get('verifier', '/v1/admin/bookings').expect(403);
    });

    it('media moderation: a verifier, not finance', async () => {
      await get('verifier', '/v1/admin/media').expect(200);
      await get('finance', '/v1/admin/media').expect(403);
    });
  });
});
