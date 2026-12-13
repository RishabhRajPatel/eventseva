// The admin panel's role matrix against the API's actual guards.
//
// `roles.ts` says it "mirrors the @AdminRoles guards in apps/backend/src/admin", and `EXPORT_KINDS`
// names `EXPORT_ROLES in admin-extras.controller.ts`. Both are true today and both are kept true by
// hand, in two codebases, linked by nothing but those comments. `roles.test.ts` is thorough but
// every assertion in it compares the UI to itself, so it cannot notice the API moving.
//
// Which way the drift goes decides how bad it is:
//
//   UI more permissive than the API  → the page is in the menu and 403s when opened.
//   UI stricter than the API         → safe, but the API is reachable by a role the product
//                                      deliberately does not show it to. Listed, not failed.
//
// This reads the backend source rather than trusting a copy of it, so the test fails when someone
// changes a guard on the API and not here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ADMIN_ROLES, canExport, canView, EXPORT_KINDS, type AdminRole, type Section } from './roles.ts';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'backend', 'src');
// Checked out with CRLF on Windows, so normalise before any `\n` is used as a landmark.
const read = (p: string) => readFileSync(join(BACKEND, p), 'utf8').replace(/\r\n/g, '\n');

/** `super` passes every guard (`admin-auth.ts`), so it is never part of a declared role list. */
const OTHERS = ADMIN_ROLES.filter((r) => r !== 'super');

/**
 * The roles a route allows, or `null` when it carries no `@AdminRoles` at all and is therefore open
 * to every signed-in admin. A method's own decorator wins; otherwise the class-level one applies.
 */
function rolesFor(file: string, method: string, path: string): AdminRole[] | null {
  const src = read(file);
  const decorator = new RegExp(`@${method}\\(${path === '' ? '\\)' : `'${path.replace(/[/:]/g, (c) => `\\${c}`)}'\\)`}`);
  const at = src.search(decorator);
  assert.notEqual(at, -1, `${method} '${path}' not found in ${file} — the route moved or was renamed`);
  // Look back over this method's own decorator block only: stop at the end of the previous member.
  const before = src.slice(0, at);
  const blockStart = Math.max(before.lastIndexOf('}\n'), before.lastIndexOf('{\n'));
  const own = /@AdminRoles\(([^)]*)\)/.exec(before.slice(blockStart));
  const cls = /@AdminRoles\(([^)]*)\)\s*@Controller\(/.exec(src);
  const found = own ?? cls;
  return found ? [...found[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1] as AdminRole) : null;
}

/** Each section of the panel, and the API call its page makes to fill itself. */
const SECTION_ROUTES: Record<Section, { file: string; method: string; path: string }> = {
  dashboard: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'dashboard' },
  vendors: { file: 'admin/admin.controller.ts', method: 'Get', path: 'vendors' },
  photos: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'media' },
  checks: { file: 'engine/catalog.controller.ts', method: 'Get', path: 'pending' },
  bookings: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'bookings' },
  payouts: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'payouts' },
  disputes: { file: 'admin/reports.controller.ts', method: 'Get', path: 'disputes' },
  escalations: { file: 'damage/damage.controller.ts', method: 'Get', path: '' },
  refunds: { file: 'admin/reports.controller.ts', method: 'Get', path: 'refunds' },
  refundRequests: { file: 'refunds/refund-requests.controller.ts', method: 'Get', path: '' },
  payments: { file: 'admin/reports.controller.ts', method: 'Get', path: 'payment-events' },
  dues: { file: 'bookings/cash.controller.ts', method: 'Get', path: '' },
  risk: { file: 'risk/risk.controller.ts', method: 'Get', path: 'cases' },
  revenue: { file: 'insights/revenue.controller.ts', method: 'Get', path: '' },
  performance: { file: 'insights/performance.controller.ts', method: 'Get', path: '' },
  broadcasts: { file: 'broadcasts/broadcasts.controller.ts', method: 'Get', path: '' },
  commission: { file: 'commission/commission.controller.ts', method: 'Get', path: 'rules' },
  overdue: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'overdue-returns' },
  reports: { file: 'admin/reports.controller.ts', method: 'Get', path: 'reports/summary' },
  complaints: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'complaints' },
  users: { file: 'admin/admin-ops.controller.ts', method: 'Get', path: 'users' },
  coupons: { file: 'coupons/coupons.controller.ts', method: 'Get', path: '' },
  featured: { file: 'featured/featured.controller.ts', method: 'Get', path: 'featured-plans' },
  categories: { file: 'admin/categories.controller.ts', method: 'Get', path: '' },
  packages: { file: 'engine/checkout.controller.ts', method: 'Get', path: '' },
  settings: { file: 'admin/settings.controller.ts', method: 'Get', path: '' },
  inspiration: { file: 'discovery/discovery.controller.ts', method: 'Get', path: '' },
  cities: { file: 'admin/admin-extras.controller.ts', method: 'Get', path: 'cities' },
  audit: { file: 'admin/admin-extras.controller.ts', method: 'Get', path: 'audit' },
  security: { file: 'admin/admin.controller.ts', method: 'Get', path: 'me' },
};

test('no page is shown to a role the API will refuse it to', () => {
  const wrong: string[] = [];
  for (const [section, route] of Object.entries(SECTION_ROUTES) as [Section, (typeof SECTION_ROUTES)[Section]][]) {
    const allowed = rolesFor(route.file, route.method, route.path);
    if (allowed === null) continue; // open to every admin: the UI cannot be too permissive.
    for (const role of OTHERS) {
      if (canView(role, section) && !allowed.includes(role)) {
        wrong.push(`${role} sees /${section} but ${route.method} '${route.path}' allows only ${allowed.join(', ')}`);
      }
    }
  }
  assert.deepEqual(wrong, [], `The menu offers pages the API answers 403 to:\n${wrong.join('\n')}`);
});

test('where the panel is stricter than the API, it is on purpose', () => {
  // Not a failure — hiding a page from a role is the product's call. But an API route that any
  // admin can call while the panel shows it to only some is worth having written down, because it
  // is least privilege that stops at the menu rather than at the server.
  const stricter: string[] = [];
  for (const [section, route] of Object.entries(SECTION_ROUTES) as [Section, (typeof SECTION_ROUTES)[Section]][]) {
    const allowed = rolesFor(route.file, route.method, route.path);
    for (const role of OTHERS) {
      const apiAllows = allowed === null || allowed.includes(role);
      if (apiAllows && !canView(role, section)) stricter.push(`${section}:${role}`);
    }
  }
  // Empty, and worth keeping that way. The one entry this list used to hold was
  // `overdue:verifier` — `GET /v1/admin/overdue-returns` carried no `@AdminRoles`, so a verifier
  // could call it directly even though the panel offers the page to support and finance only. It
  // now carries `@AdminRoles('support', 'finance')` (`apps/backend/test/admin-roles.spec.ts`
  // proves the 403), so every page in the panel is backed by a guard on the server.
  //
  // A new entry appearing here is not a failure of the API — it means someone added a page or
  // relaxed a route and left the panel as the only thing enforcing the decision. Add it with a
  // reason, or add the guard.
  assert.deepEqual(stricter.sort(), []);
});

test('the export matrix is the one the API enforces', () => {
  const src = read('admin/admin-extras.controller.ts');
  const block = /const EXPORT_ROLES: Record<ExportKind, AdminRole\[\]> = \{([\s\S]*?)\};/.exec(src);
  assert.ok(block, 'EXPORT_ROLES not found in admin-extras.controller.ts');
  const api = new Map<string, string[]>();
  for (const [, kind, list] of block[1].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
    api.set(kind, [...list.matchAll(/'([a-z]+)'/g)].map((m) => m[1]));
  }
  assert.deepEqual([...api.keys()].sort(), [...EXPORT_KINDS].sort(), 'the API offers a different set of exports');
  for (const [kind, roles] of api) {
    for (const role of OTHERS) {
      assert.equal(
        canExport(role, kind as (typeof EXPORT_KINDS)[number]),
        roles.includes(role),
        `export '${kind}': the panel and the API disagree about ${role}`,
      );
    }
  }
});

test('both sides know the same four roles', () => {
  const src = read('admin/admin-auth.ts');
  const list = /export const ADMIN_ROLES = \[([^\]]*)\]/.exec(src);
  assert.ok(list, 'ADMIN_ROLES not found in admin-auth.ts');
  const api = [...list[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(api, [...ADMIN_ROLES].sort());
});

test('super really does pass every guard, which is what the matrix assumes', () => {
  // `canView('super', …)` is hardcoded true, so if the API ever stopped exempting super the panel
  // would offer it everything and the API would refuse.
  const src = read('admin/admin-auth.ts');
  assert.match(src, /admin\.role !== 'super'/, "admin-auth.ts no longer exempts 'super' from @AdminRoles");
});
