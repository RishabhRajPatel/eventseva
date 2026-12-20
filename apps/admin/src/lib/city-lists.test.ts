// ADM-36 (remaining) — the three city routes that had no caller:
//   GET    /v1/admin/cities/:id/vendors
//   GET    /v1/admin/cities/:id/bookings
//   DELETE /v1/admin/cities/:id
//
// Everything asserted here comes from `apps/backend/src/admin/admin-extras.controller.ts:230-306`
// and the schema, not from the panel's existing types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  cityBookingRows, cityBookingsPath, CITY_LIST_PAGE, cityListQuery, cityPath, cityVendorRows, cityVendorsPath,
  coverageBody, coveragePath, describeReferences, describeSelection, isRestricted, isUnchanged, knownReferences,
  ratingText, referencesFromError, selectionFrom, toggleCategory, vendorsLosingCoverage, type CityCounts,
} from './city-coverage.ts';
import { canView } from './roles.ts';
import { describeError, isApiError } from './errors.ts';
import { subjectsQuery } from './risk.ts';
import { canSeeActivity } from './activity.ts';
import { performancePath } from './revenue.ts';
import { effectiveQuery } from './commission.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').replace(/\r\n/g, '\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').replace(/\r\n/g, '\n');
const EXTRAS = backend('admin/admin-extras.controller.ts');

const V = '11111111-1111-4111-8111-111111111111';

// ---------- paths and method ----------

test('each route is addressed exactly as the controller declares it', () => {
  assert.equal(cityPath(7), '/v1/admin/cities/7');
  assert.equal(coveragePath(7), '/v1/admin/cities/7/categories');
  assert.equal(cityVendorsPath(7), '/v1/admin/cities/7/vendors');
  assert.equal(cityBookingsPath(7), '/v1/admin/cities/7/bookings');
  for (const decorator of ["@Get('cities/:id')", "@Put('cities/:id/categories')", "@Get('cities/:id/vendors')", "@Get('cities/:id/bookings')", "@Delete('cities/:id')"]) {
    assert.ok(EXTRAS.includes(decorator), `${decorator} moved or was renamed`);
  }
});

test('the city is removed with DELETE, and nothing else on the page uses that verb', () => {
  const dialog = read(join('..', 'app', '(panel)', 'cities', 'DeleteCity.tsx'));
  assert.match(dialog, /api\.delete\(`\/v1\/admin\/cities\/\$\{cityId\}`\)/);
  const view = read(join('..', 'app', '(panel)', 'cities', 'CitiesView.tsx'));
  assert.doesNotMatch(view, /api\.delete\(/, 'the only delete must go through the confirmation dialog');
});

test('the lists take one optional page and nothing else', () => {
  assert.deepEqual(cityListQuery(1), {}, 'page 1 is the server default');
  assert.deepEqual(cityListQuery(2), { page: 2 });
  assert.deepEqual(cityListQuery(0), {}, '@Min(1) — never send a page below it');
  assert.deepEqual(cityListQuery(-3), {});
  assert.deepEqual(cityListQuery(1.5), {}, '@IsInt');
  assert.deepEqual(cityListQuery(Number.NaN), {});
  // The DTO really is just a page.
  assert.match(EXTRAS, /class CityListQuery \{\n\s+@IsOptional\(\) @Type\(\(\) => Number\) @IsInt\(\) @Min\(1\) page\?: number;\n\}/);
});

test('the page size matches the server’s own slice', () => {
  assert.equal(CITY_LIST_PAGE, 50);
  const vendors = EXTRAS.slice(EXTRAS.indexOf("@Get('cities/:id/vendors')"), EXTRAS.indexOf("@Get('cities/:id/bookings')"));
  assert.match(vendors, /LIMIT 51 OFFSET \$2/);
  assert.match(vendors, /rows\.slice\(0, 50\)/);
});

// ---------- permission gating ----------

test('all five city routes are super-only, and the panel agrees', () => {
  for (const route of ["@Get('cities/:id')", "@Put('cities/:id/categories')", "@Get('cities/:id/vendors')", "@Get('cities/:id/bookings')", "@Delete('cities/:id')"]) {
    const at = EXTRAS.indexOf(route);
    const own = /@AdminRoles\(([^)]*)\)\s*$/.exec(EXTRAS.slice(0, at));
    assert.ok(own, `${route} lost its @AdminRoles`);
    assert.deepEqual([...own[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['super'], `${route} is no longer super-only`);
  }
  assert.equal(canView('super', 'cities'), true);
  for (const role of ['support', 'finance', 'verifier'] as const) {
    assert.equal(canView(role, 'cities'), false, `${role} must not reach the cities page`);
  }
});

test('links out of the lists respect the sections a role can open', () => {
  // The panel is super-only, so in practice both are true; the lists still ask rather than assume,
  // which is what keeps them correct if the cities page is ever opened up.
  assert.equal(canView('super', 'vendors'), true);
  assert.equal(canView('super', 'bookings'), true);
  const lists = read(join('..', 'app', '(panel)', 'cities', 'CityLists.tsx'));
  assert.match(lists, /linked=\{canView\(role, 'vendors'\)\}/);
  assert.match(lists, /linked=\{canView\(role, 'bookings'\)\}/);
});

// ---------- vendor rows ----------

test('a vendor row carries every field the SELECT returns', () => {
  const [v] = cityVendorRows({
    items: [{ id: V, businessName: 'Shree Tent House', status: 'approved', ratingAvg: '4.6', ratingCount: 22, createdAt: '2026-01-10T00:00:00.000Z', category: 'Tent & decor', bookings: 40 }],
  });
  assert.deepEqual(v, {
    id: V, businessName: 'Shree Tent House', status: 'approved', ratingAvg: '4.6', ratingCount: 22,
    createdAt: '2026-01-10T00:00:00.000Z', category: 'Tent & decor', bookings: 40,
  });
});

test('ratingAvg is read as the STRING pg sends for a numeric column', () => {
  // `vendors.rating_avg` is numeric(2,1) and db.service.ts parses only DATE and INT8, so this
  // arrives as "4.6". Treating it as a number would print NaN or crash a toFixed.
  assert.match(backend('../../../database/migrations/20261021000001_init.sql').match(/rating_avg\s+numeric\(2,1\)/) ? 'ok' : '', /ok/);
  assert.equal(ratingText('4.6', 22), '4.6');
  assert.equal(ratingText(4.6, 22), '4.6', 'a number must work too, in case a parser is ever added');
  assert.equal(ratingText('4', 3), '4.0');
});

test('an unrated vendor shows a dash, never 0.0', () => {
  // rating_avg DEFAULT 0, so an unrated vendor arrives as "0.0" — printing that is a claim nobody
  // made. The count decides whether there is a rating at all.
  assert.equal(ratingText('0.0', 0), '—');
  assert.equal(ratingText(0, 0), '—');
  // A genuine zero rating from real ratings is still shown.
  assert.equal(ratingText('0.0', 4), '0.0');
  assert.equal(ratingText('nonsense', 5), '—');
});

test('a vendor row survives nulls and gaps', () => {
  const [v] = cityVendorRows({ items: [{ id: V }] });
  assert.equal(v.businessName, '');
  assert.equal(v.category, null, 'the LEFT JOIN on categories can find nothing');
  assert.equal(v.ratingCount, 0);
  assert.equal(v.bookings, 0);
  assert.equal(ratingText(v.ratingAvg, v.ratingCount), '—');
});

// ---------- booking rows ----------

test('a booking row carries every field the SELECT returns', () => {
  const [b] = cityBookingRows({
    items: [{ id: V, day: '2026-12-20', status: 'confirmed', amountPaise: 1_250_000, bookingType: 'service', vendorName: 'Shree Tent House', eventTitle: 'Verma wedding' }],
  });
  assert.deepEqual(b, {
    id: V, day: '2026-12-20', status: 'confirmed', amountPaise: 1_250_000, bookingType: 'service',
    vendorName: 'Shree Tent House', eventTitle: 'Verma wedding',
  });
});

test('bookings are matched through the event, which the screen says out loud', () => {
  const bookings = EXTRAS.slice(EXTRAS.indexOf("@Get('cities/:id/bookings')"), EXTRAS.indexOf("@Delete('cities/:id')"));
  assert.match(bookings, /JOIN events e ON e\.id = b\.event_id/);
  assert.match(bookings, /WHERE e\.city_id = \$1/);
  assert.doesNotMatch(bookings, /v\.city_id/, 'the vendor’s city is not what this list is about');
  const lists = read(join('..', 'app', '(panel)', 'cities', 'CityLists.tsx'));
  assert.match(lists, /is in \{cityName\}, newest event day first/);
});

test('a booking row survives a missing event title', () => {
  const [b] = cityBookingRows({ items: [{ id: V, day: '2026-12-20', status: 'confirmed', amountPaise: 0 }] });
  assert.equal(b.eventTitle, null);
  assert.equal(b.amountPaise, 0, 'zero paise is a real amount, not a gap');
});

test('a zero-value booking shows ₹0, not a dash', () => {
  // `amount_paise` is `int NOT NULL`, so 0 is a figure the server stated — a quote-model booking
  // not yet priced. Rendering it as "—" would hide a real number behind the word for "unknown",
  // the same confusion the performance board exists to avoid in the other direction.
  const lists = read(join('..', 'app', '(panel)', 'cities', 'CityLists.tsx'));
  const cell = /\{linked \? <Link href=\{`\/bookings\/\$\{b\.id\}`\}>\{rupees\(b\.amountPaise\)\}<\/Link> : rupees\(b\.amountPaise\)\}/;
  assert.match(lists, cell, 'the amount must render unconditionally');
  assert.doesNotMatch(lists, /!b\.amountPaise \?/, 'no falsy check may stand between a real zero and the reader');
});

// ---------- empty and malformed ----------

test('an empty list is empty, and a malformed payload does not throw', () => {
  for (const rows of [cityVendorRows, cityBookingRows]) {
    assert.deepEqual(rows({ items: [] }), []);
    assert.deepEqual(rows(undefined), []);
    assert.deepEqual(rows(null), []);
    assert.deepEqual(rows({}), []);
    assert.deepEqual(rows({ items: 'nope' }), []);
    assert.deepEqual(rows({ items: [null, 3] }), []);
  }
});

// ---------- deletion ----------

test('the server refuses to delete a city anything points at, and says what', () => {
  const del = EXTRAS.slice(EXTRAS.indexOf("@Delete('cities/:id')"));
  assert.match(del, /CITY_IN_USE/);
  assert.match(del, /HttpStatus\.CONFLICT/);
  for (const table of ['vendors', 'users', 'events', 'coupon_cities']) {
    assert.ok(del.includes(table), `the refusal no longer counts ${table}`);
  }
  // And what it removes when it does go ahead: the coverage rows, then the city. Nothing else.
  assert.match(del, /DELETE FROM city_categories WHERE city_id = \$1/);
  assert.match(del, /DELETE FROM cities WHERE id = \$1/);
});

test('deletion is irreversible, and the dialog says so and offers no undo', () => {
  const dialog = read(join('..', 'app', '(panel)', 'cities', 'DeleteCity.tsx'));
  assert.match(dialog, /This cannot be undone/);
  assert.doesNotMatch(dialog, /undo=\{/, 'there is no soft delete — an undo would be a lie');
  assert.match(dialog, /tone="danger"/);
  assert.match(dialog, /confirmLabel="Delete city"/);
  // The hide/show action next to it still DOES offer one, so the difference is deliberate.
  const view = read(join('..', 'app', '(panel)', 'cities', 'CitiesView.tsx'));
  assert.match(view, /undo=\{\{/);
  // No soft-delete column exists on cities, which is why an undo is impossible rather than merely
  // unimplemented. `users` has `deleted_at`; `cities` has nothing of the kind.
  const schema = backend('../../../database/migrations/20261021000001_init.sql');
  const cities = schema.slice(schema.indexOf('CREATE TABLE cities ('), schema.indexOf(');', schema.indexOf('CREATE TABLE cities (')));
  assert.ok(cities.includes('is_active'), 'the cities table still has the deactivation flag');
  assert.doesNotMatch(cities, /deleted_at/, 'a soft-delete column would make an undo possible');
});

test('the dialog never claims the delete will succeed', () => {
  const dialog = read(join('..', 'app', '(panel)', 'cities', 'DeleteCity.tsx'));
  assert.match(dialog, /That is not a promise/);
  assert.match(dialog, /the server checks again and may still refuse/);
});

test('what the panel can see pointing at a city is not what the server checks', () => {
  const counts: CityCounts = { vendors: 3, liveVendors: 2, users: 0, events: 1, bookings: 9, upcoming: 2 };
  assert.deepEqual(knownReferences(counts), [{ label: 'vendor', n: 3 }, { label: 'event', n: 1 }]);
  assert.equal(describeReferences(knownReferences(counts)), '3 vendors, 1 event');
  assert.deepEqual(knownReferences({ vendors: 0, liveVendors: 0, users: 0, events: 0, bookings: 0, upcoming: 0 }), []);
  // The detail route's users count excludes soft-deleted accounts; the delete check does not, and
  // the detail route reports no coupon count at all. So an empty list cannot mean "it will work".
  const detail = EXTRAS.slice(EXTRAS.indexOf("@Get('cities/:id')"), EXTRAS.indexOf("@Put('cities/:id/categories')"));
  assert.match(detail, /FROM users WHERE city_id = \$1 AND deleted_at IS NULL/);
  assert.doesNotMatch(detail, /coupon_cities/);
  const del = EXTRAS.slice(EXTRAS.indexOf("@Delete('cities/:id')"));
  assert.match(del, /FROM users WHERE city_id = \$1\) AS users/, 'the delete check counts every user row');
  assert.match(del, /coupon_cities/);
});

test('a refusal is read back with the server’s own counts, including coupons', () => {
  const err = { status: 409, code: 'CITY_IN_USE', message: 'This city is used by 3 vendors, 2 coupons. Deactivate it instead — the records that point at it must keep working.', details: { references: { vendors: 3, users: 0, events: 0, coupons: 2 } } };
  assert.equal(isApiError(err), true);
  assert.deepEqual(referencesFromError(err.details), [{ label: 'vendor', n: 3 }, { label: 'coupon', n: 2 }]);
  assert.equal(describeReferences(referencesFromError(err.details)), '3 vendors, 2 coupons');
  // The server's message is already a full sentence written for a person, so it is shown as-is
  // rather than rewritten — describeError falls through to it for an unmapped code.
  assert.equal(describeError(err), err.message);
  assert.match(describeError(err), /Deactivate it instead/);
});

test('a refusal with no usable detail degrades quietly', () => {
  assert.deepEqual(referencesFromError(undefined), []);
  assert.deepEqual(referencesFromError(null), []);
  assert.deepEqual(referencesFromError({}), []);
  assert.deepEqual(referencesFromError({ references: null }), []);
  assert.deepEqual(referencesFromError({ references: { vendors: 0, users: 0 } }), [], 'zeros are not blockers');
  assert.deepEqual(referencesFromError({ references: { widgets: 2 } }), [{ label: 'widgets', n: 2 }], 'an unknown key keeps its own name');
});

test('cancelling the dialog runs nothing', () => {
  // The request is inside onConfirm, which ActionDialog calls only on submit; cancel just closes.
  const dialog = read(join('..', 'app', '(panel)', 'cities', 'DeleteCity.tsx'));
  assert.match(dialog, /onConfirm=\{\(\) => api\.delete/);
  assert.match(dialog, /cancelLabel="Keep it"/);
  const action = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(action, /const focusCancel = !input && tone === 'danger';/, 'a destructive dialog focuses the safe choice');
  assert.match(action, /result = await onConfirm\(text\.trim\(\)\);/);
});

// ---------- loading, empty and error wiring (source-level, not rendered) ----------

test('each list normalises its rows once per render, not once per consumer', () => {
  // Both tabs used to call the normaliser three times — isEmpty, the table, and the pager — each
  // re-running the same filter+map over the page. The table and the pager now share one pass.
  const lists = read(join('..', 'app', '(panel)', 'cities', 'CityLists.tsx'));
  assert.match(lists, /const rows = cityVendorRows\(data\);/);
  assert.match(lists, /const rows = cityBookingRows\(data\);/);
  // One call each inside the render body: the remaining ones are the isEmpty callbacks, which
  // QueryView invokes separately and only when it needs them.
  assert.equal(lists.match(/cityVendorRows\(/g)?.length, 2, 'isEmpty + the single pass');
  assert.equal(lists.match(/cityBookingRows\(/g)?.length, 2);
  assert.doesNotMatch(lists, /count=\{city(Vendor|Booking)Rows\(data\)\.length\}/, 'the pager must reuse the pass');
});

test('both lists delegate their states to the shared QueryView', () => {
  const lists = read(join('..', 'app', '(panel)', 'cities', 'CityLists.tsx'));
  assert.equal(lists.match(/<QueryView/g)?.length, 2, 'one per tab');
  assert.equal(lists.match(/skeleton=\{<TableSkeleton/g)?.length, 2);
  assert.match(lists, /isEmpty=\{\(d\) => cityVendorRows\(d\)\.length === 0\}/);
  assert.match(lists, /isEmpty=\{\(d\) => cityBookingRows\(d\)\.length === 0\}/);
  assert.equal(lists.match(/empty=\{/g)?.length, 2);
  const ui = read(join('..', 'components', 'ui.tsx'));
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
});

// ---------- regression: the coverage editor, untouched ----------

test('the empty-array = unrestricted rule is exactly as it was', () => {
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.equal(isRestricted([]), false);
  assert.equal(isRestricted([3]), true);
  assert.match(describeSelection([], 9), /^Open for all 9 categories\./);
  assert.match(describeSelection([1, 2], 9), /Open for 2 of 9 categories\./);
  const detail = { coverage: [{ id: 1, name: 'A', slug: 'a', covered: true, vendors: 2 }, { id: 2, name: 'B', slug: 'b', covered: false, vendors: 5 }] };
  assert.deepEqual(selectionFrom(detail), [1]);
  assert.deepEqual(toggleCategory([1], 2), [1, 2]);
  assert.equal(isUnchanged(detail, [1]), true);
  assert.equal(vendorsLosingCoverage(detail, [1]), 5);
  assert.equal(vendorsLosingCoverage(detail, []), 0, 'lifting the restriction closes nothing');
});

test('the coverage editor still does exactly what it did', () => {
  // It was edited once since: the lint cleanup below. Its behaviour was not.
  const editor = read(join('..', 'app', '(panel)', 'cities', 'CityCoverage.tsx'));
  assert.match(editor, /const putCoverage = \(id: number, selected: number\[\]\) => api\.put<CoverageSaved>\(coveragePath\(id\), coverageBody\(selected\)\)/);
  assert.match(editor, /no ticks means the city is open for EVERYTHING/);
  assert.match(editor, /Open for all categories/);
  // Still opened from its own button, separate from the new one.
  const view = read(join('..', 'app', '(panel)', 'cities', 'CitiesView.tsx'));
  assert.match(view, /aria-label=\{`Services offered in \$\{city\.name\}`\}/);
  assert.match(view, /aria-label=\{`Vendors and bookings in \$\{city\.name\}`\}/);
  assert.match(view, /<CityCoverage key=\{coverageFor\.id\}/);
});

// ---------- the coverage editor's lint cleanup ----------
//
// SOURCE-LEVEL ASSERTIONS. The seeding rule is component logic and the Admin suite has no DOM, so
// these pin the shape of the fix rather than observing a render. What they protect is the one
// thing the change could have broken: which selection the form shows after the server answers.

test('the form is seeded while rendering, not from an effect', () => {
  const editor = read(join('..', 'app', '(panel)', 'cities', 'CityCoverage.tsx'));
  assert.doesNotMatch(editor, /useEffect/, 'the seeding effect is gone, and nothing replaced it with another');
  assert.match(editor, /if \(state\.data && state\.receivedAt !== seededAt\) \{/);
  assert.match(editor, /setSeededAt\(state\.receivedAt\);/);
  assert.match(editor, /setSelected\(null\);/);
});

test('the rendered selection is unchanged: the server’s own, until the admin ticks something', () => {
  const editor = read(join('..', 'app', '(panel)', 'cities', 'CityCoverage.tsx'));
  // The fallback is what makes resetting to null equivalent to assigning selectionFrom(detail).
  assert.match(editor, /const chosen = selected \?\? selectionFrom\(detail\);/);
  // And that fallback is the same function the old effect called, so the value cannot differ.
  const detail = { coverage: [{ id: 1, name: 'A', slug: 'a', covered: true, vendors: 2 }, { id: 2, name: 'B', slug: 'b', covered: false, vendors: 5 }] };
  assert.deepEqual(selectionFrom(detail), [1]);
  assert.equal(isUnchanged(detail, selectionFrom(detail)), true, 'a freshly seeded form has nothing to save');
});

test('a failed reload does not throw away unsaved ticks', () => {
  // `useApiQuery` stamps `receivedAt` on failures too, so without the `state.data` guard a reload
  // that returned nothing would silently clear the admin's selection. The old effect guarded on
  // the same condition; losing it in the cleanup would have been a real regression.
  const editor = read(join('..', 'app', '(panel)', 'cities', 'CityCoverage.tsx'));
  assert.match(editor, /if \(state\.data &&/, 'the data guard must survive');
  const hook = read(join('..', 'hooks', 'useApiQuery.ts'));
  assert.match(hook, /\(error: unknown\) => !cancelled && setResult\(\{ key, nonce, receivedAt: Date\.now\(\), error \}\)/);
});

test('the dead getCity helper is gone and nothing else changed hands', () => {
  const editor = read(join('..', 'app', '(panel)', 'cities', 'CityCoverage.tsx'));
  assert.doesNotMatch(editor, /const getCity/);
  // The read still goes through the shared hook, which is why the helper was dead in the first place.
  assert.match(editor, /const state = useApiQuery<AdminCityDetail>\(cityPath\(cityId\)\);/);
  // `api` is still imported and still used — for the save, and only the save.
  assert.match(editor, /^import \{ api \} from '@\/lib\/api';$/m);
  assert.equal(editor.match(/api\./g)?.length, 1, 'exactly one direct API call remains');
});

// ---------- regression: ADM-07, ADM-13, ADM-27, ADM-28, ADM-32 ----------

test('ADM-07, ADM-13, ADM-27, ADM-28 and ADM-32 behaviour is unchanged', () => {
  assert.equal(canSeeActivity('super'), true);
  assert.equal(canSeeActivity('finance'), false);
  assert.equal(performancePath(V), `/v1/admin/performance/${V}`);
  assert.deepEqual(effectiveQuery(V, ''), { vendorId: V });
  assert.deepEqual(subjectsQuery({ kind: 'vendor', minScore: '40' }), { kind: 'vendor', minScore: 40 });
  assert.deepEqual(subjectsQuery({ minScore: '101' }), {});
});
