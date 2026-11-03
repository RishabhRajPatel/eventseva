import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeNext, safePartnerNext } from './next-url.ts';

test('keeps a path on this site', () => {
  assert.equal(safeNext('/cart'), '/cart');
  assert.equal(safeNext('/account/bookings/abc?tab=money'), '/account/bookings/abc?tab=money');
});

test('refuses anything that leaves this site', () => {
  // A link someone else wrote: logging in would hand the customer to another site.
  assert.equal(safeNext('//evil.example/steal'), '/');
  assert.equal(safeNext('https://evil.example'), '/');
  assert.equal(safeNext('javascript:alert(1)'), '/');
  // Browsers that read a backslash as a slash would follow this one out.
  assert.equal(safeNext('/\\evil.example'), '/');
  assert.equal(safeNext('/ok\\..\\evil'), '/');
});

test('an absent or empty value goes home', () => {
  assert.equal(safeNext(null), '/');
  assert.equal(safeNext(undefined), '/');
  assert.equal(safeNext(''), '/');
});

test('a vendor is only ever sent to a page inside their dashboard', () => {
  assert.equal(safePartnerNext('/partner/bookings'), '/partner/bookings');
  assert.equal(safePartnerNext('/partner/services/abc?tab=price'), '/partner/services/abc?tab=price');
  // The customer side is a different session; a dashboard token cannot load it.
  assert.equal(safePartnerNext('/account/bookings'), '/partner');
  assert.equal(safePartnerNext('/'), '/partner');
  // And the usual ways out of the site are refused before that check even matters.
  assert.equal(safePartnerNext('//evil.example'), '/partner');
  assert.equal(safePartnerNext('https://evil.example/partner'), '/partner');
  assert.equal(safePartnerNext(null), '/partner');
});

test('logging in does not send a vendor back to the login page', () => {
  assert.equal(safePartnerNext('/partner/login'), '/partner');
  assert.equal(safePartnerNext('/partner/login?next=%2Fpartner'), '/partner');
});

test('a path that merely starts with the word partner is not the dashboard', () => {
  // /partnerships is someone else's page, not /partner/…
  assert.equal(safePartnerNext('/partnerships'), '/partner');
});
