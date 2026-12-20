import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bulkFormErrors, bulkTargets, describeSkip, EMPTY_BULK_FORM, EMPTY_FORM, formErrors, MAX_BULK, summariseBulk,
  toBulkBody, toCreateBody, toggleBulkTarget, type BulkForm,
} from './commission.ts';
import { canView, navFor } from './roles.ts';

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const ADVANCE = 25;

const form = (over: Partial<BulkForm> = {}): BulkForm => ({ ...EMPTY_BULK_FORM, ...over });
const valid = (over: Partial<BulkForm> = {}) => form({ vendorIds: [V1, V2], value: '8', ...over });

// ---------- a valid payload ----------

test('a vendor rollout sends vendorIds and the percent, and nothing else', () => {
  const f = valid();
  assert.deepEqual(bulkFormErrors(f, ADVANCE), {});
  assert.deepEqual(toBulkBody(f), { scope: 'vendor', vendorIds: [V1, V2], kind: 'percent', percent: 8 });
});

test('a category rollout sends categoryIds, and never the vendor list', () => {
  const f = form({ scope: 'category', categoryIds: [3, 7], vendorIds: [V1], value: '5' });
  assert.deepEqual(bulkFormErrors(f, ADVANCE), {});
  const body = toBulkBody(f);
  assert.deepEqual(body, { scope: 'category', categoryIds: [3, 7], kind: 'percent', percent: 5 });
  assert.ok(!('vendorIds' in body), 'the ignored list must not be sent');
});

test('a flat rate sends fixedPaise in paise, not rupees', () => {
  const body = toBulkBody(valid({ kind: 'fixed', value: '500' }));
  assert.equal(body.fixedPaise, 50_000);
  assert.ok(!('percent' in body));
});

test('an explicit start is sent as ISO; left empty the field is omitted so the server starts it now', () => {
  const soon = new Date(Date.now() + 3 * 86_400_000);
  const local = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}T10:00`;
  assert.equal(typeof toBulkBody(valid({ effectiveFrom: local })).effectiveFrom, 'string');
  assert.ok(!('effectiveFrom' in toBulkBody(valid())));
  assert.ok(!('note' in toBulkBody(valid())));
  assert.equal(toBulkBody(valid({ note: '  Diwali rates  ' })).note, 'Diwali rates');
});

// ---------- invalid and missing ----------

test('an empty rollout is refused before it is sent', () => {
  assert.match(bulkFormErrors(form({ value: '8' }), ADVANCE).targets ?? '', /at least one vendor/i);
  assert.match(bulkFormErrors(form({ scope: 'category', value: '8' }), ADVANCE).targets ?? '', /at least one category/i);
});

test('over the server cap is refused, at the server\'s own number', () => {
  const many = Array.from({ length: MAX_BULK + 1 }, (_, i) => i + 1);
  assert.match(bulkFormErrors(form({ scope: 'category', categoryIds: many, value: '8' }), ADVANCE).targets ?? '', /at most 200/i);
  // Exactly the cap is allowed.
  assert.equal(bulkFormErrors(form({ scope: 'category', categoryIds: many.slice(0, MAX_BULK), value: '8' }), ADVANCE).targets, undefined);
});

test('a duplicated target is refused, as the server would', () => {
  assert.match(bulkFormErrors(form({ vendorIds: [V1, V1], value: '8' }), ADVANCE).targets ?? '', /once/i);
});

test('a missing or impossible rate is refused', () => {
  assert.ok(bulkFormErrors(valid({ value: '' }), ADVANCE).value);
  assert.ok(bulkFormErrors(valid({ value: '101' }), ADVANCE).value);
  assert.ok(bulkFormErrors(valid({ value: '1.234' }), ADVANCE).value, 'more than two decimal places');
  assert.ok(bulkFormErrors(valid({ value: '-1' }), ADVANCE).value);
  // Commission above the advance would make a payout negative — the server refuses it too.
  assert.match(bulkFormErrors(valid({ value: '30' }), ADVANCE).value ?? '', /advance/i);
});

test('a start in the past is refused, with the same minute of slack as the server', () => {
  const past = new Date(Date.now() - 86_400_000);
  const local = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}T10:00`;
  assert.match(bulkFormErrors(valid({ effectiveFrom: local }), ADVANCE).effectiveFrom ?? '', /now or in the future/i);
});

test('the rate rules are the single-rule rules, so the two forms cannot drift', () => {
  // Same value, same advance → same verdict on the shared fields.
  const single = formErrors({ ...EMPTY_FORM, scope: 'vendor', vendorId: V1, value: '30' }, ADVANCE);
  const bulk = bulkFormErrors(valid({ value: '30' }), ADVANCE);
  assert.equal(bulk.value, single.value);
});

// ---------- editing ----------

test('toggling a target adds and removes without mutating the form given', () => {
  const f = valid({ vendorIds: [V1] });
  const added = toggleBulkTarget(f, V2);
  assert.deepEqual(added.vendorIds, [V1, V2]);
  assert.deepEqual(f.vendorIds, [V1], 'the original form must be untouched');
  assert.deepEqual(toggleBulkTarget(added, V1).vendorIds, [V2]);

  const c = form({ scope: 'category', categoryIds: [1] });
  assert.deepEqual(toggleBulkTarget(c, 2).categoryIds, [1, 2]);
  assert.deepEqual(toggleBulkTarget(c, 1).categoryIds, []);
});

test('bulkTargets reads the list the scope selects', () => {
  assert.deepEqual(bulkTargets(form({ scope: 'vendor', vendorIds: [V1], categoryIds: [9] })), [V1]);
  assert.deepEqual(bulkTargets(form({ scope: 'category', vendorIds: [V1], categoryIds: [9] })), [9]);
});

// ---------- the response, where partial is normal ----------

test('a complete success says so without mentioning skips', () => {
  assert.equal(summariseBulk({ publishedCount: 12, skippedCount: 0 }), '12 published.');
});

test('a partial result is reported as partial, never as plain success', () => {
  const s = summariseBulk({ publishedCount: 9, skippedCount: 3 });
  assert.match(s, /9 published/);
  assert.match(s, /3 skipped/);
});

test('a rollout that published nothing is never called a success', () => {
  const s = summariseBulk({ publishedCount: 0, skippedCount: 5 });
  assert.match(s, /nothing was published/i);
  assert.doesNotMatch(s, /^\d+ published\.$/);
});

test('a skipped target is explained by its code, falling back to the server sentence', () => {
  const named = (s: { vendorId?: string; categoryId?: number }) => (s.vendorId ? 'Raj DJ' : `Category ${s.categoryId}`);
  assert.match(
    describeSkip({ vendorId: V1, code: 'COMMISSION_OVERLAPS', message: 'raw server text' }, named),
    /Raj DJ — Another rate for this already covers/,
  );
  // An unknown code keeps the server's own words rather than inventing any.
  assert.equal(
    describeSkip({ categoryId: 4, code: 'SOMETHING_NEW', message: 'A newer reason.' }, named),
    'Category 4 — A newer reason.',
  );
});

// ---------- the single-rule path must be untouched ----------

test('the single-rule body is unchanged by any of this', () => {
  assert.deepEqual(toCreateBody({ ...EMPTY_FORM, scope: 'vendor', vendorId: V1, kind: 'percent', value: '8' }), {
    scope: 'vendor', vendorId: V1, kind: 'percent', percent: 8,
  });
});

// ---------- authorization ----------

test('commission stays finance/super only, so the rollout screen is too', () => {
  assert.equal(canView('super', 'commission'), true);
  assert.equal(canView('finance', 'commission'), true);
  for (const role of ['verifier', 'support'] as const) {
    assert.equal(canView(role, 'commission'), false);
    assert.ok(!navFor(role).some((n) => n.section === 'commission'));
  }
});
