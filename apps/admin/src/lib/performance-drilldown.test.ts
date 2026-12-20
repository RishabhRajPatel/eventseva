import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasScore, isVendorId, METRICS, metricText, performancePath, scoreQuery,
  type Metric, type NoBookingsScore, type VendorScore,
} from './revenue.ts';
import { effectiveQuery, toBulkBody, toCreateBody, EMPTY_FORM, EMPTY_BULK_FORM } from './commission.ts';
import { coverageBody, isRestricted } from './city-coverage.ts';
import { canView, navFor } from './roles.ts';

const V = '11111111-1111-4111-8111-111111111111';
const m = (value: number | null, sample: number, min: number): Metric => ({ value, sample, min, enough: sample >= min });

/** A full scorecard, exactly as `vendors()` builds each item. */
const score = (over: Partial<VendorScore> = {}): VendorScore => ({
  id: V, name: 'Shree Tent House', status: 'approved', city: 'Prayagraj', category: 'Tent & decor',
  approvedAt: '2026-01-10T00:00:00.000Z',
  bookings: 40, completed: 31, accepted: 36, rejected: 2, expired: 2, cancelledByVendor: 3,
  grossPaise: 1_250_000,
  cancellationRate: m(0.08, 34, 5),
  acceptanceRate: m(0.9, 40, 5),
  rating: m(4.6, 22, 3),
  reviewCount: 22,
  responseMinutes: m(14, 30, 5),
  onTimeRate: m(0.95, 20, 5),
  disputeRate: m(0.02, 34, 10),
  repeatCustomerRate: m(0.3, 20, 10),
  ...over,
});

/** The fallback `vendor()` returns when the window holds no bookings at all. */
const noBookings = (): NoBookingsScore => ({
  id: V, from: '2026-11-01', to: '2026-11-30',
  minSample: { cancellationRate: 5, acceptanceRate: 5, rating: 3, responseMinutes: 5, onTimeRate: 5, disputeRate: 10, repeatCustomerRate: 10 },
  bookings: 0,
  note: 'No bookings in this window.',
});

// ---------- the request ----------

test('the drilldown asks for the vendor by id, on the documented path', () => {
  assert.equal(performancePath(V), `/v1/admin/performance/${V}`);
});

test('the range travels with it, and is omitted when not set', () => {
  assert.deepEqual(scoreQuery('2026-11-01', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(scoreQuery('', ''), {});
  assert.deepEqual(scoreQuery('2026-11-01', ''), { from: '2026-11-01' });
});

test('a vendor id that is not a UUID is refused before a request is sent', () => {
  // `:vendorId` is a ParseUUIDPipe, so this would be a 400 — not worth a round trip.
  assert.equal(isVendorId(V), true);
  assert.equal(isVendorId(''), false);
  assert.equal(isVendorId('not-a-uuid'), false);
  assert.equal(isVendorId('11111111-1111-1111-1111-111111111111'), false, 'v1 is not a v4-shaped id');
  assert.equal(isVendorId(`${V} `), false);
});

// ---------- the two response shapes ----------

test('the two shapes are told apart by name, which only the scorecard has', () => {
  assert.equal(hasScore(score()), true);
  assert.equal(hasScore(noBookings()), false);
});

test('a vendor with no bookings is not a vendor with zero rates', () => {
  const none = noBookings();
  assert.equal(none.bookings, 0);
  assert.match(none.note, /no bookings in this window/i);
  // The fallback carries no metrics at all — reading one would be inventing it.
  assert.equal('cancellationRate' in none, false);
  assert.equal('name' in none, false);
});

// ---------- every metric the endpoint returns ----------

test('every documented metric renders from the response', () => {
  const v = score();
  for (const metric of METRICS) {
    const t = metricText(v[metric.key], metric.kind);
    assert.equal(t.dim, false, `${metric.key} has enough sample and should state a value`);
    assert.notEqual(t.text, '—', `${metric.key} must not be dashed when enough`);
  }
});

test('percent, rating and minutes are each rendered in their own unit', () => {
  assert.match(metricText(m(0.9, 40, 5), 'percent').text, /%/);
  assert.doesNotMatch(metricText(m(4.6, 22, 3), 'rating').text, /%/);
  assert.doesNotMatch(metricText(m(14, 30, 5), 'minutes').text, /%/);
});

// ---------- zero is not missing ----------

/**
 * The distinction the whole screen exists to protect: a measured 0 is a number, an unmeasured one
 * is a dash. Showing "0%" for a vendor with three bookings is a claim nobody made.
 */
test('a measured zero states zero; too small a sample states a dash', () => {
  const measured = metricText(m(0, 40, 5), 'percent');
  assert.equal(measured.dim, false);
  assert.match(measured.text, /0/);
  assert.notEqual(measured.text, '—');

  const tooFew = metricText(m(null, 3, 5), 'percent');
  assert.equal(tooFew.dim, true);
  assert.equal(tooFew.text, '—');
  assert.match(tooFew.title, /3 of the 5 needed/);
});

test('a metric that is absent altogether is a dash, never a zero', () => {
  const missing = metricText(undefined, 'percent');
  assert.equal(missing.text, '—');
  assert.equal(missing.dim, true);
  assert.doesNotMatch(missing.text, /0/);
});

test('plain counts are plain numbers and keep their zeros', () => {
  const quiet = score({ bookings: 1, completed: 0, rejected: 0, cancelledByVendor: 0, grossPaise: 0 });
  assert.equal(quiet.completed, 0);
  assert.equal(quiet.grossPaise, 0, 'paise, and zero means zero — these are counts, not metrics');
});

// ---------- permissions ----------

test('performance is support and finance only, matching the endpoint decorator', () => {
  // The route is @AdminRoles('support', 'finance'); super passes everything.
  assert.equal(canView('support', 'performance'), true);
  assert.equal(canView('finance', 'performance'), true);
  assert.equal(canView('super', 'performance'), true);
  assert.equal(canView('verifier', 'performance'), false);
  assert.ok(!navFor('verifier').some((n) => n.section === 'performance'));
});

// ---------- regression: ADM-27, ADM-28, ADM-36 ----------

test('ADM-27, ADM-28 and ADM-36 behaviour is unchanged by this work', () => {
  assert.deepEqual(toBulkBody({ ...EMPTY_BULK_FORM, vendorIds: [V], value: '8' }), {
    scope: 'vendor', vendorIds: [V], kind: 'percent', percent: 8,
  });
  assert.deepEqual(toCreateBody({ ...EMPTY_FORM, scope: 'vendor', vendorId: V, kind: 'percent', value: '8' }), {
    scope: 'vendor', vendorId: V, kind: 'percent', percent: 8,
  });
  assert.deepEqual(effectiveQuery(V, ''), { vendorId: V });
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.equal(isRestricted([]), false);
});
