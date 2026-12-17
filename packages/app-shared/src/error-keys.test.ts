// Which sentence an error maps to. docs/UX.md §5: never a raw code, never "Error 500" — a
// sentence saying what happened and what to do next, in the reader's language.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byStatus, chooseError, isKnown } from './error-keys.ts';

test('a known code gets its own sentence', () => {
  assert.equal(chooseError('SLOT_TAKEN', 409).key, 'errors.SLOT_TAKEN');
  assert.equal(chooseError('PRICE_CHANGED', 409).key, 'errors.PRICE_CHANGED');
  assert.equal(chooseError('OTP_INVALID', 400).key, 'errors.OTP_INVALID');
});

test('an unknown code falls back to one chosen by HTTP status', () => {
  const table: Array<[number, string]> = [
    [0, 'errors.NETWORK'],
    [401, 'errors.UNAUTHORIZED'],
    [403, 'errors.FORBIDDEN'],
    [404, 'errors.NOT_FOUND'],
    [409, 'errors.CONFLICT'],
    [429, 'errors.RATE_LIMITED'],
    [500, 'errors.SERVER'],
    [503, 'errors.SERVER'],
    [422, 'errors.VALIDATION'],
    [400, 'errors.VALIDATION'],
  ];
  for (const [status, expected] of table) {
    assert.equal(byStatus(status), expected, `status ${status}`);
    assert.equal(chooseError('SOMETHING_THE_SERVER_ADDED_LATER', status).key, expected, `status ${status} via chooseError`);
  }
});

test('every key it can return is a translation key, never a bare code', () => {
  for (const code of ['SLOT_TAKEN', 'NOPE_NOT_A_REAL_CODE', 'RATE_LIMITED']) {
    for (const status of [0, 400, 401, 409, 429, 500]) {
      const { key } = chooseError(code, status);
      assert.match(key, /^(errors|common|coupon)\./, `${code}/${status} -> ${key}`);
    }
  }
});

test('429 carries the wait the server asked for, and a sane default without one', () => {
  assert.equal(chooseError('RATE_LIMITED', 429, { retryAfterSec: 45 }).vars.seconds, 45);
  assert.equal(chooseError('RATE_LIMITED', 429).vars.seconds, 30);
});

test('counted errors pass their numbers through', () => {
  assert.equal(chooseError('NOT_AVAILABLE', 409, { available: 3 }).key, 'errors.NOT_AVAILABLE_COUNT');
  assert.equal(chooseError('NOT_AVAILABLE', 409, { available: 3 }).vars.available, 3);
  assert.equal(chooseError('ACCOUNT_HAS_ACTIVE_BOOKINGS', 409, { bookings: 2 }).vars.count, 2);
  assert.equal(chooseError('TOO_YOUNG', 400, { minAge: 25 }).vars.minAge, 25);
  // Without the detail it still says something rather than "undefined".
  assert.equal(chooseError('TOO_YOUNG', 400).vars.minAge, 21);
});

test('a quantity range uses whichever bounds exist', () => {
  assert.equal(chooseError('QUANTITY_OUT_OF_RANGE', 400, { min: 2, max: 10 }).vars.rangeKey, 'errors.RANGE_BETWEEN');
  assert.equal(chooseError('QUANTITY_OUT_OF_RANGE', 400, { min: 2 }).vars.rangeKey, 'errors.RANGE_AT_LEAST');
});

test('a coupon says why it did not apply', () => {
  assert.equal(chooseError('COUPON_NOT_APPLICABLE', 400, { reason: 'min_amount', minAmountPaise: 250_000 }).key, 'coupon.reasons.minAmount');
  assert.equal(chooseError('COUPON_NOT_APPLICABLE', 400, { reason: 'min_amount', minAmountPaise: 250_000 }).amountPaise, 250_000);
  assert.equal(chooseError('COUPON_NOT_APPLICABLE', 400, { reason: 'category' }).key, 'coupon.reasons.category');
  // An unrecognised reason must not fall through to something that reads as a code.
  assert.equal(chooseError('COUPON_NOT_APPLICABLE', 400, { reason: 'who-knows' }).key, 'errors.COUPON_NOT_APPLICABLE');
});

test('an OTP limit says when, not just that', () => {
  const c = chooseError('OTP_LIMIT', 429, { retryAt: '2026-11-05T09:30:00+05:30' });
  assert.equal(c.key, 'errors.OTP_LIMIT_UNTIL');
  assert.equal(c.at, '2026-11-05T09:30:00+05:30');
  // No timestamp: the plain sentence, not a broken one.
  assert.equal(chooseError('OTP_LIMIT', 429).key, 'errors.OTP_LIMIT');
});

test('the codes the front ends rely on are all known', () => {
  for (const code of ['NETWORK', 'SLOT_TAKEN', 'PRICE_CHANGED', 'BOOKING_EXPIRED', 'NOT_AVAILABLE', 'RATE_LIMITED', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION']) {
    assert.ok(isKnown(code), code);
  }
  assert.equal(isKnown('A_CODE_THAT_DOES_NOT_EXIST'), false);
});
