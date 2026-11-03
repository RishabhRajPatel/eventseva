import assert from 'node:assert/strict';
import { test } from 'node:test';
import { USER_COOKIE, VENDOR_COOKIE, parseUser, userFromCookieString } from './user-cookie.ts';

const user = { id: 'u1', name: 'Asha', phone: '+919876543210', language: 'hi' };
const vendor = { ...user, vendor: { id: 'v1', status: 'approved' } };
const cookie = (name: string, value: unknown) => `${name}=${encodeURIComponent(JSON.stringify(value))}`;

test('reads the logged-in customer out of the cookie jar', () => {
  const jar = `other=1; ${cookie(USER_COOKIE, user)}; another=2`;
  assert.deepEqual(userFromCookieString(jar), user);
});

test('no cookie means nobody is logged in', () => {
  assert.equal(userFromCookieString(''), null);
  assert.equal(userFromCookieString('other=1; another=2'), null);
});

test('anything malformed reads as logged out rather than throwing', () => {
  // A cookie someone else set, or one left over from an older version of the site.
  assert.equal(parseUser('not json'), null);
  assert.equal(parseUser('{}'), null);
  assert.equal(parseUser(JSON.stringify({ id: 'u1' })), null, 'a user with no phone');
  assert.equal(parseUser(JSON.stringify({ id: '', phone: '+91…' })), null, 'an empty id');
});

test('an unknown language falls back to English', () => {
  const odd = parseUser(JSON.stringify({ ...user, language: 'fr' }));
  assert.equal(odd?.language, 'en');
});

test('a missing name is null, not the string "undefined"', () => {
  const noName = parseUser(JSON.stringify({ id: 'u1', phone: '+919876543210' }));
  assert.equal(noName?.name, null);
});

// ---- the two sessions ----

test('the customer and the vendor are read from their own cookies', () => {
  // One person may be both. Logging in to the dashboard must not change who is shopping, and the
  // two cookies carry different tokens on the server, so they are never read from one another.
  const jar = `${cookie(USER_COOKIE, user)}; ${cookie(VENDOR_COOKIE, vendor)}`;
  assert.deepEqual(userFromCookieString(jar, USER_COOKIE), user);
  assert.deepEqual(userFromCookieString(jar, VENDOR_COOKIE)?.vendor, { id: 'v1', status: 'approved' });

  // A vendor logged in with no customer login is not a customer.
  assert.equal(userFromCookieString(cookie(VENDOR_COOKIE, vendor), USER_COOKIE), null);
});

test('a vendor who has not started a business yet reads as having none', () => {
  const noBusiness = parseUser(JSON.stringify({ ...user, vendor: null }));
  assert.equal(noBusiness?.vendor, null);
});

test('a made-up business status is dropped rather than trusted', () => {
  // The dashboard decides what to show from this; an unknown value must not read as approved.
  const forged = parseUser(JSON.stringify({ ...user, vendor: { id: 'v1', status: 'approved_lol' } }));
  assert.equal(forged?.vendor, null);
});

test('the customer cookie carries no business at all', () => {
  // `vendor` is absent (not null) on a customer cookie, so nothing can read a business out of it.
  assert.equal('vendor' in (parseUser(JSON.stringify(user)) ?? {}), false);
});
