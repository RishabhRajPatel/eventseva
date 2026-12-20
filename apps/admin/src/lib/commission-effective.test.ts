import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectiveErrors, effectiveQuery, effectiveSource, isPlatformDefault, rateSummary, toBulkBody, toCreateBody,
  EMPTY_FORM, EMPTY_BULK_FORM, type EffectiveRate,
} from './commission.ts';
import { canView, navFor } from './roles.ts';

const V = '11111111-1111-4111-8111-111111111111';
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

/** Exactly what `effectiveFor` returns: the vendor, the moment, and the resolved rate. */
const rate = (over: Partial<EffectiveRate> = {}): EffectiveRate => ({
  vendorId: V, vendorName: 'Shree Tent House', at: '2027-03-03T06:30:00.000Z',
  ruleId: 'rule-1', scope: 'vendor', kind: 'percent', percent: 12, fixedPaise: 0, ...over,
});

// ---------- the request ----------

test('the query carries the vendor, and the moment only when one was asked for', () => {
  assert.deepEqual(effectiveQuery(V, ''), { vendorId: V });
  assert.deepEqual(effectiveQuery(V, '   '), { vendorId: V }, 'a blank date is not a moment');
  const q = effectiveQuery(V, '2027-03-03T12:00');
  assert.equal(q.vendorId, V);
  assert.equal(typeof q.at, 'string');
  assert.equal(q.at, new Date('2027-03-03T12:00').toISOString(), 'sent as ISO, as @IsISO8601 expects');
});

test('a vendor must be chosen; a malformed date is refused', () => {
  assert.match(effectiveErrors('', '').vendorId ?? '', /choose a vendor/i);
  assert.equal(effectiveErrors(V, '').vendorId, undefined);
  assert.match(effectiveErrors(V, 'not-a-date').at ?? '', /not a real date/i);
});

/**
 * The whole purpose of `at` is to ask about the PAST — "why was this booking charged 12% in
 * March". Publishing refuses a past date; this must not, or the screen cannot answer the question
 * it exists for.
 */
test('a date in the past is accepted here, unlike when publishing', () => {
  const lastYear = '2025-03-03T10:00';
  assert.deepEqual(effectiveErrors(V, lastYear), {});
  assert.ok(effectiveQuery(V, lastYear).at);
});

// ---------- each scope the contract can return ----------

test("a vendor's own rate is named as theirs", () => {
  assert.match(effectiveSource(rate({ scope: 'vendor' })), /this vendor's own/i);
});

test('a category rate says why it applied — the vendor has none of their own', () => {
  assert.match(effectiveSource(rate({ scope: 'category' })), /category's published rate/i);
  assert.match(effectiveSource(rate({ scope: 'category' })), /none of their own/i);
});

test('a published platform rate is distinguished from the default', () => {
  const published = effectiveSource(rate({ scope: 'platform', ruleId: 'rule-9' }));
  const fallback = effectiveSource(rate({ scope: 'platform', ruleId: null }));
  assert.match(published, /platform-wide published rate/i);
  assert.match(fallback, /platform default from Settings/i);
  assert.notEqual(published, fallback, 'these are different answers and must read differently');
});

// ---------- ruleId: null is a RATE, not an empty result ----------

test('no published rule means the platform default applies, not that nothing was found', () => {
  const none = rate({ ruleId: null, scope: 'platform', kind: 'percent', percent: 18 });
  assert.equal(isPlatformDefault(none), true);
  assert.equal(isPlatformDefault(rate()), false);
  // It still carries a real, applicable rate — 18%, from platform settings.
  assert.equal(rateSummary(none, rupees), '18%');
  assert.doesNotMatch(effectiveSource(none), /no commission|not charged|nothing/i);
});

// ---------- units ----------

test('a percent rate shows the percent, and a flat rate shows rupees', () => {
  assert.equal(rateSummary(rate({ kind: 'percent', percent: 12.5, fixedPaise: 0 }), rupees), '12.5%');
  assert.equal(rateSummary(rate({ kind: 'fixed', percent: 0, fixedPaise: 50_000 }), rupees), '₹500 a booking');
});

/**
 * Both numbers are ALWAYS present in the response — a fixed rate carries `percent: 0` and a
 * percent rate carries `fixedPaise: 0`. Reading the wrong one shows a confident "0%" or "₹0".
 */
test('the kind decides which number is meaningful; the other is always zero and must be ignored', () => {
  const fixed = rate({ kind: 'fixed', percent: 0, fixedPaise: 250_00 });
  assert.equal(rateSummary(fixed, rupees), '₹250 a booking');
  assert.doesNotMatch(rateSummary(fixed, rupees), /0%/);

  const pct = rate({ kind: 'percent', percent: 9, fixedPaise: 0 });
  assert.equal(rateSummary(pct, rupees), '9%');
  assert.doesNotMatch(rateSummary(pct, rupees), /₹0/);
});

// ---------- permissions ----------

test('only finance and super can reach commission, so this read is gated the same way', () => {
  assert.equal(canView('finance', 'commission'), true);
  assert.equal(canView('super', 'commission'), true);
  for (const role of ['verifier', 'support'] as const) {
    assert.equal(canView(role, 'commission'), false);
    assert.ok(!navFor(role).some((n) => n.section === 'commission'));
  }
});

// ---------- regression: ADM-27 and the single-rule path ----------

test('ADM-27 bulk body is unchanged by this work', () => {
  assert.deepEqual(toBulkBody({ ...EMPTY_BULK_FORM, vendorIds: [V], value: '8' }), {
    scope: 'vendor', vendorIds: [V], kind: 'percent', percent: 8,
  });
});

test('the single-rule body is unchanged by this work', () => {
  assert.deepEqual(toCreateBody({ ...EMPTY_FORM, scope: 'vendor', vendorId: V, kind: 'percent', value: '8' }), {
    scope: 'vendor', vendorId: V, kind: 'percent', percent: 8,
  });
});
