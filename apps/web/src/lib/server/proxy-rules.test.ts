import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORWARD, isBlocked } from './proxy-rules.ts';

test('the browser cannot reach a route that would hand it a token', () => {
  // These are the ones whose answer contains an access or refresh token.
  assert.ok(isBlocked('v1/auth/otp/verify'));
  assert.ok(isBlocked('v1/auth/refresh'));
  // And the ones that spend the session, which /auth/logout does on the server instead.
  assert.ok(isBlocked('v1/auth/logout'));
  assert.ok(isBlocked('v1/auth/logout-all'));
});

test('everything the site actually uses still goes through', () => {
  for (const path of [
    'v1/auth/otp/send',
    'v1/categories',
    'v1/vendors',
    'v1/quotes',
    'v1/engine-bookings',
    'v1/checkouts',
    'v1/bookings/abc/pay',
    'v1/me',
  ]) {
    assert.equal(isBlocked(path), false, path);
  }
});

test('no cookie header is forwarded to the API', () => {
  // The API is told who is calling by the bearer token the proxy adds, and by nothing else; a
  // forwarded cookie would be a second, unchecked way in.
  assert.ok(!FORWARD.includes('cookie'));
  assert.ok(!FORWARD.includes('authorization'));
  assert.ok(FORWARD.includes('idempotency-key'), 'retries depend on this reaching the API');
});

test('the vendor proxy is the same rules, so neither side can ask for a token', () => {
  // `/api/*` and `/papi/*` are one function with a different cookie namespace (createProxy), so a
  // route blocked for a customer is blocked for a vendor too. Logging in and out goes through
  // /auth/login, /auth/partner-login and /auth/logout, which keep the pair on the server.
  assert.ok(isBlocked('v1/auth/otp/verify'));
  // What the dashboard actually calls, all allowed.
  for (const path of [
    'v1/partner/dashboard',
    'v1/partner/engine-services',
    'v1/partner/bookings/abc/accept',
    'v1/partner/calendar/block',
    'v1/partner/inventory',
    'v1/partner/earnings',
    'v1/partner/vendor',
  ]) {
    assert.equal(isBlocked(path), false, path);
  }
});
