// ADM-07 — the dashboard's recent-activity feed.
//
// Everything asserted here is taken from the route's own SELECT and decorators
// (`apps/backend/src/admin/admin-ops.controller.ts:171-181`), not from the panel's existing types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  ACTIVITY_LIMIT, ACTIVITY_PATH, activityItems, activityTarget, canSeeActivity, type ActivityEntry,
} from './activity.ts';
import { ADMIN_ROLES } from './roles.ts';
import { hasScore, metricText, performancePath } from './revenue.ts';
import { effectiveQuery, toBulkBody, EMPTY_BULK_FORM } from './commission.ts';
import { coverageBody, isRestricted } from './city-coverage.ts';
import { describeError, isApiError } from './errors.ts';

const V = '11111111-1111-4111-8111-111111111111';

const row = (over: Partial<ActivityEntry> = {}): Record<string, unknown> => ({
  id: 9, action: 'vendor.approve', targetType: 'vendor', targetId: V, requestId: 'req-abc',
  createdAt: '2026-12-18T09:30:00.000Z', adminEmail: 'ops@eventseva.in', adminRole: 'super',
  ...over,
});

// ---------- the request ----------

test('the feed is read from the documented path, with no parameters', () => {
  assert.equal(ACTIVITY_PATH, '/v1/admin/dashboard/activity');
});

test('the window is the server’s own LIMIT 20, not a number the panel chose', () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'backend', 'src', 'admin', 'admin-ops.controller.ts'),
    'utf8',
  ).replace(/\r\n/g, '\n');
  const at = src.indexOf("@Get('dashboard/activity')");
  assert.notEqual(at, -1, 'the activity route moved or was renamed');
  const body = src.slice(at, at + 700);
  assert.match(body, new RegExp(`LIMIT ${ACTIVITY_LIMIT}\\b`), 'ACTIVITY_LIMIT no longer matches the route');
  assert.match(body, /ORDER BY l\.id DESC/, 'the route no longer orders by id');
  // No pager and no filters are offered because the route accepts neither.
  assert.doesNotMatch(body, /@Query\(/, 'the route now takes parameters — the screen could offer them');
});

// ---------- permission gating ----------

test('the feed is super-only, behind the same gate as the audit log', () => {
  assert.equal(canSeeActivity('super'), true);
  for (const role of ADMIN_ROLES.filter((r) => r !== 'super')) {
    assert.equal(canSeeActivity(role), false, `${role} must not see the activity feed`);
  }
});

test('the guard on the route still says super, read from the backend source', () => {
  // Drift here is the leak the controller's comment warns about: the audit log is super-only, and
  // a dashboard widget of the same rows must not quietly widen that.
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'backend', 'src', 'admin', 'admin-ops.controller.ts'),
    'utf8',
  ).replace(/\r\n/g, '\n');
  const at = src.indexOf("@Get('dashboard/activity')");
  const own = /@AdminRoles\(([^)]*)\)\s*$/.exec(src.slice(0, at));
  assert.ok(own, 'the activity route no longer carries its own @AdminRoles');
  assert.deepEqual([...own[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['super']);
});

// ---------- parsing and ordering ----------

test('every field the SELECT returns is read, and nothing else is invented', () => {
  const [e] = activityItems({ items: [row()] });
  assert.deepEqual(e, {
    id: 9, action: 'vendor.approve', targetType: 'vendor', targetId: V, requestId: 'req-abc',
    createdAt: '2026-12-18T09:30:00.000Z', adminEmail: 'ops@eventseva.in', adminRole: 'super',
  });
  // before/after are columns on the table but are NOT selected by this route.
  assert.equal('before' in e, false);
  assert.equal('after' in e, false);
});

test('the server’s order is preserved, even when the timestamps disagree with it', () => {
  // `ORDER BY l.id DESC` is the authority: rows written in one transaction share a timestamp, and
  // a clock that steps back puts an older stamp on a newer row. Sorting here would invent an order.
  const items = activityItems({
    items: [
      row({ id: 30, createdAt: '2026-12-18T08:00:00.000Z' }),
      row({ id: 29, createdAt: '2026-12-18T09:00:00.000Z' }),
      row({ id: 28, createdAt: '2026-12-18T09:00:00.000Z' }),
    ],
  });
  assert.deepEqual(items.map((i) => i.id), [30, 29, 28]);
});

test('timestamps are passed through exactly as the server sent them', () => {
  const [e] = activityItems({ items: [row({ createdAt: '2026-01-02T03:04:05.678Z' })] });
  assert.equal(e.createdAt, '2026-01-02T03:04:05.678Z');
});

// ---------- missing and optional fields ----------

test('requestId is optional — it predates the column and is null on older rows', () => {
  assert.equal(activityItems({ items: [row({ requestId: null })] })[0].requestId, null);
  const without = row();
  delete (without as Record<string, unknown>).requestId;
  assert.equal(activityItems({ items: [without] })[0].requestId, null);
});

test('a row missing fields is kept, not dropped, and reads as a dash', () => {
  const sparse = activityItems({ items: [{ id: 4, createdAt: '2026-12-18T09:30:00.000Z' }] });
  assert.equal(sparse.length, 1, 'an unreadable action is still an action that happened');
  assert.equal(sparse[0].action, '');
  assert.equal(sparse[0].targetId, null);
  const t = activityTarget(sparse[0]);
  assert.equal(t.type, '—');
  assert.equal(t.text, '—');
  assert.equal(t.href, null);
});

test('a blank string is treated as missing, never shown as an empty cell', () => {
  const [e] = activityItems({ items: [row({ targetId: '   ', requestId: '' })] });
  assert.equal(e.targetId, null);
  assert.equal(e.requestId, null);
  assert.equal(activityTarget(e).text, '—');
});

// ---------- the target column ----------

test('a target links only where an admin page exists for it', () => {
  assert.equal(activityTarget({ targetType: 'vendor', targetId: V }).href, `/vendors/${V}`);
  assert.equal(activityTarget({ targetType: 'booking', targetId: V }).href, `/bookings/${V}`);
  assert.equal(activityTarget({ targetType: 'coupon', targetId: 'DIWALI20' }).href, null);
});

test('a uuid target is shortened for reading but keeps the whole id on hover', () => {
  const t = activityTarget({ targetType: 'vendor', targetId: V });
  assert.equal(t.text, '11111111');
  assert.equal(t.title, V, 'the full id must stay available');
  // A non-uuid target is shown WHOLE. Not every target_id is a uuid: coupon codes, category ids
  // and export kinds all land here, and taking the first eight characters of one would show a
  // different coupon's name. The fixture is deliberately longer than eight characters — an
  // eight-character code is unchanged by truncation and would hide the bug.
  assert.equal(activityTarget({ targetType: 'coupon', targetId: 'DIWALI2026SALE' }).text, 'DIWALI2026SALE');
  assert.equal(activityTarget({ targetType: 'category', targetId: '147' }).text, '147');
});

// ---------- empty, and malformed payloads ----------

test('an empty feed is empty, and a malformed one does not throw', () => {
  assert.deepEqual(activityItems({ items: [] }), []);
  assert.deepEqual(activityItems(undefined), []);
  assert.deepEqual(activityItems(null), []);
  assert.deepEqual(activityItems({}), []);
  assert.deepEqual(activityItems({ items: 'nope' }), []);
  assert.deepEqual(activityItems({ items: [null, 'x'] }), []);
});

// ---------- loading, failure and retry ----------
//
// THESE ARE WIRING AND MESSAGE CHECKS, NOT RENDER TESTS. The Admin suite is `node --test` with no
// DOM, and adding one was not approved, so nothing below proves a pixel. What they do prove is
// that the section hands its states to the shared components that implement them, instead of
// hand-rolling branches that could quietly drift from the rest of the panel — and that the two failures
// this route can actually produce are worded for a person.

const COMPONENT = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'app', '(panel)', 'dashboard', 'RecentActivity.tsx'),
  'utf8',
).replace(/\r\n/g, '\n');

test('loading, empty and error states are delegated to QueryView, not reimplemented', () => {
  assert.match(COMPONENT, /<QueryView\b/, 'the section must use the shared state handling');
  assert.match(COMPONENT, /skeleton=\{<TableSkeleton/, 'a loading skeleton is passed');
  assert.match(COMPONENT, /isEmpty=\{\(d\) => activityItems\(d\)\.length === 0\}/);
  assert.match(COMPONENT, /empty=\{<EmptyState/);
  // QueryView wires its own retry from state.reload, so the section must not pass a dead one.
  const ui = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'ui.tsx'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
});

test('the request is sent once, with no query parameters', () => {
  assert.match(COMPONENT, /useApiQuery<ActivityFeed>\(ACTIVITY_PATH\)/);
  assert.equal(COMPONENT.match(/useApiQuery</g)?.length, 1, 'exactly one query — the dashboard must not fan out');
});

test('a failed load is explained in words, and a refused one offers no pointless retry', () => {
  const network = describeError({ status: 0, code: 'NETWORK', message: '' });
  assert.match(network, /connection|reached/i);
  assert.doesNotMatch(network, /NETWORK/, 'a raw code is never shown');

  // 403 is what this route answers a non-super admin. ErrorState hides "Try again" for it, because
  // retrying a permission refusal cannot work.
  const refused = { status: 403, code: 'FORBIDDEN', message: 'Forbidden' };
  assert.equal(isApiError(refused), true);
  const ui = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'ui.tsx'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ui, /const forbidden = isApiError\(error\) && error\.code === 'FORBIDDEN'/);
  assert.match(ui, /onRetry && !forbidden/, 'retry must stay hidden for a refusal');
});

// ---------- regression: ADM-13, ADM-27, ADM-28, ADM-36 ----------

test('ADM-13, ADM-27, ADM-28 and ADM-36 behaviour is unchanged by this work', () => {
  assert.equal(performancePath(V), `/v1/admin/performance/${V}`);
  assert.equal(hasScore({ id: V, from: '2026-11-01', to: '2026-11-30', minSample: {}, bookings: 0, note: 'x' }), false);
  assert.equal(metricText({ value: null, sample: 3, min: 5, enough: false }, 'percent').text, '—');
  assert.deepEqual(toBulkBody({ ...EMPTY_BULK_FORM, vendorIds: [V], value: '8' }), {
    scope: 'vendor', vendorIds: [V], kind: 'percent', percent: 8,
  });
  assert.deepEqual(effectiveQuery(V, ''), { vendorId: V });
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.equal(isRestricted([]), false);
});
