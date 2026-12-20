import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cityPath, coverageBody, coveragePath, describeSelection, isRestricted, isUnchanged, selectionFrom, sortedIds,
  toggleCategory, vendorsLosingCoverage, type AdminCityDetail,
} from './city-coverage.ts';
import { canView, navFor } from './roles.ts';

/** The shape `GET /v1/admin/cities/:id` returns: every ACTIVE TOP-LEVEL category, flagged. */
const detail = (covered: number[], vendors: Record<number, number> = {}): Pick<AdminCityDetail, 'coverage'> => ({
  coverage: [
    { id: 1, name: 'Tent & decor', slug: 'tent', covered: covered.includes(1), vendors: vendors[1] ?? 0 },
    { id: 2, name: 'Catering', slug: 'catering', covered: covered.includes(2), vendors: vendors[2] ?? 0 },
    { id: 3, name: 'Photography', slug: 'photo', covered: covered.includes(3), vendors: vendors[3] ?? 0 },
    { id: 4, name: 'Transport', slug: 'transport', covered: covered.includes(4), vendors: vendors[4] ?? 0 },
  ],
});

// ---------- the empty-array semantic, which is the whole feature ----------

test('an empty selection means EVERY category, never none', () => {
  // `city_categories` holds the RESTRICTION, so no rows is the absence of one. Reading it the
  // other way round would show a new city as selling nothing and refuse every vendor signup.
  assert.equal(isRestricted([]), false);
  assert.equal(isRestricted([2]), true);

  const words = describeSelection([], 4);
  assert.match(words, /all 4 categories/i);
  assert.doesNotMatch(words, /\b0 (of|categories)\b/i);
  assert.doesNotMatch(words, /none|no categories|nothing/i);
});

test('a city with no rows reads as unrestricted, not as empty', () => {
  const city = detail([]);
  assert.deepEqual(selectionFrom(city), []);
  assert.equal(isRestricted(selectionFrom(city)), false);
});

test('ticking every category is still a restriction, and says so', () => {
  assert.equal(isRestricted([1, 2, 3, 4]), true);
  assert.match(describeSelection([1, 2, 3, 4], 4), /recorded as a restriction/i);
});

// ---------- reading the server's state ----------

test('a restricted city comes back with exactly its ticked categories', () => {
  assert.deepEqual(selectionFrom(detail([3, 1])), [1, 3]);
  assert.equal(isRestricted(selectionFrom(detail([3, 1]))), true);
});

test('the selection is sorted and de-duplicated, so one choice is one payload', () => {
  assert.deepEqual(sortedIds([3, 1, 3, 2, 1]), [1, 2, 3]);
  assert.deepEqual(sortedIds([]), []);
});

// ---------- editing ----------

test('toggling adds and removes without touching the rest', () => {
  assert.deepEqual(toggleCategory([1, 3], 2), [1, 2, 3]);
  assert.deepEqual(toggleCategory([1, 2, 3], 2), [1, 3]);
  assert.deepEqual(toggleCategory([], 4), [4]);
  // Untick the last one and you are back to unrestricted, not to "nothing allowed".
  assert.deepEqual(toggleCategory([4], 4), []);
  assert.equal(isRestricted(toggleCategory([4], 4)), false);
});

test('toggling never mutates the city data it was given', () => {
  const city = detail([1, 2]);
  const before = JSON.stringify(city);
  const selected = selectionFrom(city);
  toggleCategory(selected, 3);
  toggleCategory(selected, 1);
  assert.equal(JSON.stringify(city), before, 'the detail object must be untouched');
  assert.deepEqual(selected, [1, 2], 'the original selection array must be untouched');
});

test('nothing to save when the selection still matches the server', () => {
  const city = detail([2, 4]);
  assert.equal(isUnchanged(city, [4, 2]), true);
  assert.equal(isUnchanged(city, [2]), false);
  assert.equal(isUnchanged(city, [2, 4, 1]), false);
  // Unrestricted → unrestricted is also unchanged.
  assert.equal(isUnchanged(detail([]), []), true);
  assert.equal(isUnchanged(detail([]), [1]), false);
});

// ---------- vendor counts ----------

test('counts the approved vendors whose category is about to be closed', () => {
  const city = detail([1, 2, 3, 4], { 1: 5, 2: 3, 3: 2, 4: 7 });
  // Keeping 1 and 2 closes 3 and 4 → 2 + 7.
  assert.equal(vendorsLosingCoverage(city, [1, 2]), 9);
  assert.equal(vendorsLosingCoverage(city, [1, 2, 3, 4]), 0);
  // Lifting the restriction closes nothing, so nobody is affected.
  assert.equal(vendorsLosingCoverage(city, []), 0);
});

test('the per-category vendor counts come from the server, not from arithmetic here', () => {
  const city = detail([1], { 1: 11, 2: 0 });
  assert.equal(city.coverage.find((c) => c.id === 1)?.vendors, 11);
  assert.equal(city.coverage.find((c) => c.id === 2)?.vendors, 0);
});

// ---------- the request the server will receive ----------

test('the request goes to the documented paths', () => {
  assert.equal(cityPath(7), '/v1/admin/cities/7');
  assert.equal(coveragePath(7), '/v1/admin/cities/7/categories');
});

test('the payload is the sorted id list the contract asks for', () => {
  // CoverageDto is `{ categoryIds: number[] }`, max 200, ints — nothing else may be sent.
  assert.deepEqual(coverageBody([3, 1, 2]), { categoryIds: [1, 2, 3] });
  assert.deepEqual(coverageBody([2, 2, 2]), { categoryIds: [2] });
  assert.deepEqual(Object.keys(coverageBody([1])), ['categoryIds']);
  // The lift-the-restriction case must send an EMPTY ARRAY, not omit the field and not send null.
  const lifted = coverageBody([]);
  assert.deepEqual(lifted, { categoryIds: [] });
  assert.ok(Array.isArray(lifted.categoryIds));
});

// ---------- authorization ----------

test('cities stay super-admin only, so the coverage editor is too', () => {
  assert.equal(canView('super', 'cities'), true);
  for (const role of ['verifier', 'support', 'finance'] as const) {
    assert.equal(canView(role, 'cities'), false);
    assert.ok(!navFor(role).some((n) => n.section === 'cities'));
  }
});
