// ADM-32 — the risk subjects list.
//
// Everything asserted here comes from the route's own DTO, SQL and decorators
// (`apps/backend/src/risk/risk.controller.ts:20-65`, `risk.service.ts:203-242`,
// `risk.rules.ts:257-272`), not from the panel's existing types — those types were written in
// Phase H and had never been checked against a response, because nothing called the route.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  BAND, CASE_STATUSES, MIN_SCORE_MAX, MIN_SCORE_MIN, minScoreError, ruleLabel, subjectHref, subjectRows,
  SUBJECTS_PAGE_SIZE, SUBJECTS_PATH, subjectsQuery, type RiskSubject,
} from './risk.ts';
import { ADMIN_ROLES, canView } from './roles.ts';
import { activityItems, canSeeActivity } from './activity.ts';
import { hasScore, metricText, performancePath } from './revenue.ts';
import { effectiveQuery, toBulkBody, EMPTY_BULK_FORM } from './commission.ts';
import { coverageBody, isRestricted } from './city-coverage.ts';

const here = dirname(fileURLToPath(import.meta.url));
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').replace(/\r\n/g, '\n');

const V = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';

/** One row, exactly as the SELECT in `subjects()` builds it (plus the `band` the map adds). */
const row = (over: Partial<RiskSubject> = {}): Record<string, unknown> => ({
  subjectKind: 'vendor', subjectId: V, subjectName: 'Shree Tent House',
  score: 55, band: 'medium', signals: 3, rules: ['otp_attempts', 'refund_rate'],
  lastSignalAt: '2026-12-17T11:00:00.000Z', caseId: null, caseStatus: null,
  ...over,
});

// ---------- the request ----------

test('the list is read from the documented path', () => {
  assert.equal(SUBJECTS_PATH, '/v1/admin/risk/subjects');
});

test('only the three parameters the DTO declares are ever sent', () => {
  assert.deepEqual(subjectsQuery({ kind: 'vendor', minScore: '40', page: 3 }), { kind: 'vendor', minScore: 40, page: 3 });
  assert.deepEqual(subjectsQuery({}), {});
  assert.deepEqual(subjectsQuery({ kind: '', minScore: '', page: 1 }), {}, 'page 1 is the default — not worth sending');
  // minScore is @IsInt, so it must leave as a number, not the string from the box.
  assert.equal(typeof subjectsQuery({ minScore: '40' }).minScore, 'number');
});

test('a subject kind outside the DTO’s list is dropped rather than sent', () => {
  // `@IsIn(['user','vendor'])` — anything else is a 400, and a URL is user-editable.
  assert.deepEqual(subjectsQuery({ kind: 'admin' }), {});
  assert.deepEqual(subjectsQuery({ kind: 'USER' }), {});
  assert.deepEqual(subjectsQuery({ kind: 'user' }), { kind: 'user' });
});

test('an unsendable minimum score is caught before the request, with the DTO’s own bounds', () => {
  assert.equal(MIN_SCORE_MIN, 0);
  assert.equal(MIN_SCORE_MAX, 100);
  assert.equal(minScoreError(''), null, 'blank means no filter, which is valid');
  assert.equal(minScoreError('40'), null);
  assert.equal(minScoreError('0'), null);
  assert.equal(minScoreError('100'), null);
  assert.match(minScoreError('101') ?? '', /0 to 100/);
  assert.match(minScoreError('-1') ?? '', /whole number/);
  assert.match(minScoreError('4.5') ?? '', /whole number/);
  assert.match(minScoreError('abc') ?? '', /whole number/);
  // ...and an invalid one is never sent: the list shows everybody instead of 400ing.
  assert.deepEqual(subjectsQuery({ minScore: '101' }), {});
  assert.deepEqual(subjectsQuery({ minScore: 'abc' }), {});
});

test('the DTO bounds, the page size and the path still match the backend source', () => {
  const controller = backend('risk/risk.controller.ts');
  assert.match(controller, /@Get\('subjects'\)/, 'the route moved or was renamed');
  assert.match(controller, /minScore\?: number;/);
  assert.match(controller, new RegExp(`@Min\\(${MIN_SCORE_MIN}\\) @Max\\(${MIN_SCORE_MAX}\\) minScore`));
  assert.match(controller, /const SUBJECTS = \['user', 'vendor'\] as const;/);
  const service = backend('risk/risk.service.ts');
  assert.match(service, new RegExp(`^const PAGE = ${SUBJECTS_PAGE_SIZE};$`, 'm'), 'the server page size changed');
});

// ---------- permission gating ----------

test('the subjects list is support and finance only, matching the controller', () => {
  // Class-level @AdminRoles('support', 'finance') on AdminRiskController; super passes everything.
  assert.equal(canView('support', 'risk'), true);
  assert.equal(canView('finance', 'risk'), true);
  assert.equal(canView('super', 'risk'), true);
  assert.equal(canView('verifier', 'risk'), false);
  const controller = backend('risk/risk.controller.ts');
  const guard = /@AdminRoles\(([^)]*)\)\s*@Controller\('v1\/admin\/risk'\)/.exec(controller);
  assert.ok(guard, 'the risk controller no longer carries a class-level @AdminRoles');
  assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['support', 'finance']);
  // The route itself must not override that with something wider.
  const at = controller.indexOf("@Get('subjects')");
  assert.doesNotMatch(controller.slice(controller.lastIndexOf('}', at), at), /@AdminRoles/);
});

test('a vendor is linked only for a role that can open vendor pages', () => {
  assert.equal(subjectHref({ subjectKind: 'vendor', subjectId: V }, { vendors: true }), `/vendors/${V}`);
  assert.equal(subjectHref({ subjectKind: 'vendor', subjectId: V }, { vendors: false }), null);
  // finance can read risk but has no vendors section, so it must get no link.
  assert.equal(canView('finance', 'vendors'), false);
  assert.equal(subjectHref({ subjectKind: 'vendor', subjectId: V }, { vendors: canView('finance', 'vendors') }), null);
  assert.equal(subjectHref({ subjectKind: 'vendor', subjectId: V }, { vendors: canView('support', 'vendors') }), `/vendors/${V}`);
});

test('a customer is never linked, because the panel has no customer page', () => {
  // (panel)/users is a list, and its search matches phone or name — never an id. A link would go
  // nowhere, so there is none.
  assert.equal(subjectHref({ subjectKind: 'user', subjectId: U }, { vendors: true }), null);
  const ops = backend('admin/admin-ops.controller.ts');
  assert.match(ops, /u\.phone LIKE '%' \|\| \$1 \|\| '%' OR u\.name ILIKE/);
  assert.doesNotMatch(ops.slice(ops.indexOf("@Get('users')"), ops.indexOf("@Get('users')") + 600), /u\.id::text =/);
});

// ---------- both subject kinds ----------

test('both subject kinds the endpoint can return are handled', () => {
  const [vendor, user] = subjectRows({
    items: [row(), row({ subjectKind: 'user', subjectId: U, subjectName: 'Asha Verma' })],
  });
  assert.equal(vendor.subjectKind, 'vendor');
  assert.equal(user.subjectKind, 'user');
  // Both kinds come from the same LEFT JOINs, so both can carry a null name.
  assert.equal(subjectRows({ items: [row({ subjectName: null })] })[0].subjectName, null);
});

test('a case on the row is carried through exactly as the server sent it', () => {
  const [withCase] = subjectRows({ items: [row({ caseId: U, caseStatus: 'investigating' })] });
  assert.equal(withCase.caseId, U);
  assert.equal(withCase.caseStatus, 'investigating');
  for (const status of CASE_STATUSES) {
    assert.equal(subjectRows({ items: [row({ caseId: U, caseStatus: status })] })[0].caseStatus, status);
  }
  // No live case is a null pair, not an invented "open".
  const [none] = subjectRows({ items: [row()] });
  assert.equal(none.caseId, null);
  assert.equal(none.caseStatus, null);
});

// ---------- severity and ordering are the server's ----------

test('the band is read off the row and never derived from the score', () => {
  // The server's own bandFor is `score >= 60 ? high : score >= 40 ? medium : low`. If the panel
  // recomputed it, this row — a 10 that the server called high — would come back "low".
  const [odd] = subjectRows({ items: [row({ score: 10, band: 'high' })] });
  assert.equal(odd.band, 'high');
  assert.equal(odd.score, 10);
  const [other] = subjectRows({ items: [row({ score: 95, band: 'low' })] });
  assert.equal(other.band, 'low');
});

test('every band the server can send has words of its own', () => {
  for (const band of ['low', 'medium', 'high'] as const) {
    assert.ok(BAND[band].label.length > 0, `${band} must read as something`);
  }
  // None of them is phrased as a verdict: this module says "look", never "fraud".
  const words = Object.values(BAND).map((b) => b.label.toLowerCase()).join(' ');
  assert.doesNotMatch(words, /fraud|guilty|criminal|suspect/);
});

test('the server’s order is preserved, including its tiebreaker', () => {
  // ORDER BY score DESC, lastSignalAt DESC, subject_id — and the service says why the last one is
  // there: without it, OFFSET paging shows one subject twice and another never.
  const items = subjectRows({
    items: [
      row({ subjectId: 'a', score: 70 }),
      row({ subjectId: 'b', score: 55, lastSignalAt: '2026-12-18T10:00:00.000Z' }),
      row({ subjectId: 'c', score: 55, lastSignalAt: '2026-12-17T10:00:00.000Z' }),
      row({ subjectId: 'd', score: 12 }),
    ],
  });
  assert.deepEqual(items.map((s) => s.subjectId), ['a', 'b', 'c', 'd']);
});

test('the rows are passed through in whatever order they arrived — the panel sorts nothing', () => {
  // The property under test is pass-through, not the server's choice of order. The input below is
  // deliberately NOT score-descending; the server would never send it that way, and that is the
  // point — a re-sort here is invisible against a fixture that is already sorted, so the fixture
  // must not be. Ordering is a server decision end to end, and the client keeping its own idea of
  // it is how a list starts disagreeing with the pager that walks it.
  const items = subjectRows({
    items: [row({ subjectId: 'low', score: 5 }), row({ subjectId: 'high', score: 90 }), row({ subjectId: 'mid', score: 50 })],
  });
  assert.deepEqual(items.map((s) => s.subjectId), ['low', 'high', 'mid']);
});

test('low scores are kept — the list is not filtered to the review threshold', () => {
  // "A customer sitting on 25 points has not been accused of anything … but somebody investigating
  // a related account should be able to see that they exist."
  const items = subjectRows({ items: [row({ score: 70, band: 'high' }), row({ score: 5, band: 'low', subjectId: U })] });
  assert.equal(items.length, 2);
  assert.equal(items[1].score, 5);
});

// ---------- rule names and labels ----------

test('a rule reads with the catalogue’s own label, and falls back to its raw name', () => {
  const catalogue = [{ rule: 'otp_attempts', label: 'Repeated sign-in attempts', subject: 'user' as const, severity: 'high' as const, score: 20, windowHours: 24, fires: 'six or more codes' }];
  assert.equal(ruleLabel('otp_attempts', catalogue), 'Repeated sign-in attempts');
  // Not in the catalogue, or the catalogue has not loaded: the raw name, never a guess.
  assert.equal(ruleLabel('brand_new_rule', catalogue), 'brand_new_rule');
  assert.equal(ruleLabel('otp_attempts', undefined), 'otp_attempts');
  assert.equal(ruleLabel('otp_attempts', []), 'otp_attempts');
});

test('the rules array is carried whole, in the order the server aggregated it', () => {
  const [s] = subjectRows({ items: [row({ rules: ['refund_rate', 'otp_attempts'] })] });
  assert.deepEqual(s.rules, ['refund_rate', 'otp_attempts']);
});

// ---------- null, missing and incomplete records ----------

test('a row with nulls and gaps is kept and reads safely', () => {
  const [s] = subjectRows({ items: [{ subjectKind: 'user', subjectId: U, score: 30, band: 'low' }] });
  assert.equal(s.subjectName, null);
  assert.equal(s.signals, 0);
  assert.deepEqual(s.rules, []);
  assert.equal(s.lastSignalAt, '');
  assert.equal(s.caseId, null);
  assert.equal(s.caseStatus, null);
});

test('a blank name is treated as no name, and a junk band falls to the mildest reading', () => {
  assert.equal(subjectRows({ items: [row({ subjectName: '   ' })] })[0].subjectName, null);
  // An unknown band must not be read as something worse than the server said.
  const [s] = subjectRows({ items: [row({ band: 'catastrophic' as unknown as RiskSubject['band'] })] });
  assert.equal(s.band, 'low');
  assert.equal(subjectRows({ items: [row({ caseStatus: 'invented' as unknown as RiskSubject['caseStatus'] })] })[0].caseStatus, null);
});

test('an empty list is empty, and a malformed payload does not throw', () => {
  assert.deepEqual(subjectRows({ items: [] }), []);
  assert.deepEqual(subjectRows(undefined), []);
  assert.deepEqual(subjectRows(null), []);
  assert.deepEqual(subjectRows({}), []);
  assert.deepEqual(subjectRows({ items: 'nope' }), []);
  assert.deepEqual(subjectRows({ items: [null, 7] }), []);
});

// ---------- loading, failure and retry wiring ----------
//
// SOURCE-LEVEL ASSERTIONS, NOT RENDERED UI. The Admin suite is `node --test` with no DOM, and
// adding one was not approved, so nothing below observes a rendered state. What they pin is that
// the tab hands its states to the same shared components as every other screen, and that the
// drilldowns it offers are routes the API already serves.

const VIEW = readFileSync(join(here, '..', 'app', '(panel)', 'risk', 'RiskView.tsx'), 'utf8').replace(/\r\n/g, '\n');

test('the subjects tab normalises its rows once per render', () => {
  // Was three passes — isEmpty, the table and the pager. The table and pager now share one.
  assert.match(VIEW, /const rows = subjectRows\(data\);/);
  assert.equal(VIEW.match(/subjectRows\(/g)?.length, 2, 'isEmpty + the single pass');
  assert.doesNotMatch(VIEW, /count=\{subjectRows\(data\)\.length\}/, 'the pager must reuse the pass');
});

test('loading, empty and error states are delegated to QueryView, not reimplemented', () => {
  const tab = VIEW.slice(VIEW.indexOf('function Subjects('), VIEW.indexOf('/** Every signal,'));
  assert.match(tab, /<QueryView\b/);
  assert.match(tab, /skeleton=\{<TableSkeleton cols=\{SUBJECT_COLS\}/);
  assert.match(tab, /isEmpty=\{\(d\) => subjectRows\(d\)\.length === 0\}/);
  assert.match(tab, /empty=\{\s*<EmptyState/);
  assert.match(tab, /useApiQuery<RiskSubjectPage>\(SUBJECTS_PATH, subjectsQuery\(/);
  // QueryView supplies the retry itself, from the hook's reload.
  const ui = readFileSync(join(here, '..', 'components', 'ui.tsx'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
});

test('the review threshold and the band come from the response, never from a constant here', () => {
  const tab = VIEW.slice(VIEW.indexOf('function Subjects('), VIEW.indexOf('/** Every signal,'));
  assert.match(tab, /\{data\.reviewAt\} points or more/, 'the threshold must be the served number');
  assert.match(tab, /BAND\[s\.band\]\.label/, 'the band must be the served band');
  assert.doesNotMatch(tab, /\b40\b|\b60\b/, 'no threshold may be written into the screen');
  assert.doesNotMatch(tab, /bandFor|s\.score >=/, 'the panel must not classify anybody');
});

test('both drilldowns use routes the API already serves', () => {
  const tab = VIEW.slice(VIEW.indexOf('function Subjects('), VIEW.indexOf('/** Every signal,'));
  // The case file: GET /v1/admin/risk/cases/:id, already rendered by this page's CaseFile.
  assert.match(tab, /onOpen\(s\.caseId as string\)/);
  assert.match(VIEW, /useApiQuery<RiskCaseFile>\(`\/v1\/admin\/risk\/cases\/\$\{id\}`\)/);
  // The signals list filtered to one subject: SignalsQuery.subjectId has always accepted a uuid.
  assert.match(tab, /tab: 'signals', kind: s\.subjectKind, subjectId: s\.subjectId/);
  assert.match(VIEW, /useApiQuery<RiskSignalPage>\('\/v1\/admin\/risk\/signals', \{ kind, subjectId, page \}\)/);
  assert.match(backend('risk/risk.controller.ts'), /@IsOptional\(\) @IsUUID\(\) subjectId\?: string;/);
});

// ---------- regression: ADM-07, ADM-13, ADM-27, ADM-28, ADM-36 ----------

test('the risk page’s existing tabs and case moves are untouched', () => {
  assert.match(VIEW, /useApiQuery<RiskCasePage>\('\/v1\/admin\/risk\/cases'/);
  assert.match(VIEW, /useApiQuery<RiskRules>\('\/v1\/admin\/risk\/rules'\)/);
  assert.match(VIEW, /api\.post\('\/v1\/admin\/risk\/scan'\)/);
  assert.match(VIEW, /api\.post\(`\/v1\/admin\/risk\/cases\/\$\{c\.id\}\//);
  // The default tab is still Cases: an existing link must land where it always did.
  assert.match(VIEW, /\.find\(\(x\) => x === params\.get\('tab'\)\) \?\? 'cases'/);
});

test('ADM-07, ADM-13, ADM-27, ADM-28 and ADM-36 behaviour is unchanged by this work', () => {
  assert.equal(canSeeActivity('super'), true);
  assert.equal(canSeeActivity('support'), false);
  assert.deepEqual(activityItems({ items: 'nope' }), []);
  assert.equal(performancePath(V), `/v1/admin/performance/${V}`);
  assert.equal(hasScore({ id: V, from: '2026-11-01', to: '2026-11-30', minSample: {}, bookings: 0, note: 'x' }), false);
  assert.equal(metricText({ value: null, sample: 3, min: 5, enough: false }, 'percent').text, '—');
  assert.deepEqual(toBulkBody({ ...EMPTY_BULK_FORM, vendorIds: [V], value: '8' }), {
    scope: 'vendor', vendorIds: [V], kind: 'percent', percent: 8,
  });
  assert.deepEqual(effectiveQuery(V, ''), { vendorId: V });
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.equal(isRestricted([]), false);
  assert.ok(ADMIN_ROLES.includes('super'));
});
