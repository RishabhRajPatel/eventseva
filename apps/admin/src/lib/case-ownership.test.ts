// ADM-30b — taking ownership of a dispute case and a risk case.
//
// From `disputes.controller.ts:57-59, 102-106`, `disputes.service.ts:248-259, 434-442`,
// `risk.controller.ts:41-43, 83-87` and `risk.service.ts:414-424` — not from the panel's types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  ASSIGN_ERRORS, assignBody, canTakeCase, disputeAssignPath, ownershipOf, riskAssignPath, takeLabel,
} from './case-ownership.ts';
import { can, canView } from './roles.ts';
import { isLive as disputeIsLive, movesFor } from './dispute-cases.ts';
import { isLive as riskIsLive, MOVES_FOR } from './risk.ts';
import { createSchedule, schedulePatch } from './broadcasts.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const DISPUTE_C = backend('disputes/disputes.controller.ts');
const DISPUTE_S = backend('disputes/disputes.service.ts');
const RISK_C = backend('risk/risk.controller.ts');
const RISK_S = backend('risk/risk.service.ts');
const TAKE = read(join('..', 'components', 'TakeCase.tsx'));
const DISPUTES = read(join('..', 'app', '(panel)', 'disputes', 'DisputeCases.tsx'));
const RISK = read(join('..', 'app', '(panel)', 'risk', 'RiskView.tsx'));

/**
 * Source with comments removed. These files EXPLAIN why there is no picker — naming
 * `admin_users` and the super-only audit route to do it — so a bare text search finds the
 * explanation and reports it as the violation. What matters is the code.
 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CASE = '33333333-3333-4333-8333-333333333333';

// ---------- the request ----------

test('each route is addressed exactly as its controller declares it', () => {
  assert.equal(disputeAssignPath(CASE), `/v1/admin/dispute-cases/${CASE}/assign`);
  assert.equal(riskAssignPath(CASE), `/v1/admin/risk/cases/${CASE}/assign`);
  assert.match(DISPUTE_C, /@Post\(':id\/assign'\)/);
  assert.match(RISK_C, /@Post\('cases\/:id\/assign'\)/);
});

test('both routes take the same one-field body, and that is all that is sent', () => {
  assert.deepEqual(assignBody(ME), { adminId: ME });
  assert.deepEqual(Object.keys(assignBody(ME)), ['adminId']);
  for (const controller of [DISPUTE_C, RISK_C]) {
    assert.match(controller, /class AssignDto \{\n\s+@IsUUID\(\) adminId: string;\n\}/);
  }
});

test('the actor is the session; the target is the body — which is why self-assign works', () => {
  // `assign(@Admin() admin, @Param id, @Body body)` → service(admin.adminId, id, body.adminId).
  assert.match(DISPUTE_C, /assign\(@Admin\(\) admin: AdminContext, @Param\('id', ParseUUIDPipe\) id: string, @Body\(\) body: AssignDto\) \{\n\s+return this\.disputes\.assign\(admin\.adminId, id, body\.adminId\);/);
  assert.match(RISK_C, /assign\(@Admin\(\) admin: AdminContext, @Param\('id', ParseUUIDPipe\) id: string, @Body\(\) body: AssignDto\) \{\n\s+return this\.risk\.assign\(admin\.adminId, id, body\.adminId\);/);
});

test('the id sent is the signed-in admin’s own, from the session', () => {
  const session = read(join('..', 'lib', 'session.ts'));
  assert.match(session, /admin: \{ id: string; email: string; role: string \}/);
  assert.match(TAKE, /const me = session\.admin;/);
  assert.match(TAKE, /onConfirm=\{\(\) => api\.post\(path, assignBody\(me\.id\)\)\}/);
  // No other id can reach the body: there is no picker and no second source.
  assert.equal(TAKE.match(/assignBody\(/g)?.length, 1);
  assert.doesNotMatch(TAKE, /adminId:/, 'the body is built by the helper, never inline');
});

test('no assignee picker and no admin directory exist anywhere in this feature', () => {
  for (const src of [TAKE, read(join('..', 'lib', 'case-ownership.ts'))]) {
    assert.doesNotMatch(code(src), /admin_users|\/v1\/admin\/audit|admins/i);
    assert.doesNotMatch(code(src), /useApiQuery|<select|<option/, 'no list is fetched and nothing is picked from');
  }
  // The only admins list in the API is on the super-only audit response, which these
  // support/finance routes could never read.
  const extras = backend('admin/admin-extras.controller.ts');
  assert.match(extras, /SELECT id, email, role FROM admin_users ORDER BY email/);
  const at = extras.indexOf("@Get('audit')");
  assert.match(extras.slice(extras.lastIndexOf('}', at), at), /@AdminRoles\('super'\)/);
});

// ---------- ownership ----------

test('ownership is read from assignedTo against the signed-in admin', () => {
  assert.equal(ownershipOf(null, ME), 'unassigned');
  assert.equal(ownershipOf(undefined, ME), 'unassigned');
  assert.equal(ownershipOf('', ME), 'unassigned');
  assert.equal(ownershipOf(ME, ME), 'mine');
  assert.equal(ownershipOf(OTHER, ME), 'theirs');
});

test('a case already mine offers nothing to take', () => {
  assert.equal(canTakeCase('mine'), false);
  assert.equal(canTakeCase('unassigned'), true);
  assert.equal(canTakeCase('theirs'), true);
  assert.match(TAKE, /if \(!canTakeCase\(ownership\)\) \{/);
  assert.match(TAKE, /You are holding this \{what\} \(\{me\.email\}\)\./);
});

test('taking a case from somebody else names them, on the button and in the dialog', () => {
  // Both services overwrite `assigned_to` without complaint, so the screen is the only thing that
  // can make a takeover non-silent.
  assert.equal(takeLabel('theirs', 'ops@eventseva.in'), 'Take it from ops@eventseva.in');
  assert.equal(takeLabel('unassigned'), 'Take this case');
  assert.equal(takeLabel('mine'), 'You have this case');
  assert.equal(takeLabel('theirs', null), 'Take it from the current owner');
  assert.match(TAKE, /title=\{ownership === 'theirs' \? `Take this \$\{what\} from \$\{assignedToEmail \?\? 'its current owner'\}\?`/);
  assert.match(TAKE, /will no longer be holding it/);
  assert.match(TAKE, /tone=\{ownership === 'theirs' \? 'danger' : 'primary'\}/);
  assert.match(DISPUTE_S, /UPDATE disputes SET assigned_to = \$2/);
  assert.match(RISK_S, /UPDATE risk_cases SET assigned_to = \$2/);
});

test('no unassign is offered, because the DTO cannot express it', () => {
  // @IsUUID() and not optional; neither service accepts null.
  assert.doesNotMatch(TAKE, /unassign|Release|Give it back|hand it back to nobody['"]/i);
  assert.match(TAKE, /There is no way to hand it back to nobody\./);
  assert.doesNotMatch(DISPUTE_C, /@IsOptional\(\)[^\n]*adminId/);
  assert.doesNotMatch(RISK_C, /@IsOptional\(\)[^\n]*adminId/);
});

// ---------- closed cases: the two routes differ ----------

test('a closed RISK case is refused by the server, and the button is not offered on one', () => {
  assert.match(RISK_S, /UPDATE risk_cases SET assigned_to = \$2 WHERE id = \$1 AND closed_at IS NULL RETURNING id/);
  assert.match(RISK_S, /'Case not found or already closed\.'/);
  assert.equal(riskIsLive({ status: 'open' }), true);
  assert.equal(riskIsLive({ status: 'investigating' }), true);
  assert.equal(riskIsLive({ status: 'cleared' }), false);
  assert.equal(riskIsLive({ status: 'action_taken' }), false);
  assert.match(RISK, /\{investigate && isLive\(c\) \? \(/);
});

test('a decided DISPUTE is NOT refused by the server — the panel withholds the button itself', () => {
  // `lock()` checks existence only. So this is the panel's judgement, and the code says so.
  const lock = DISPUTE_S.slice(DISPUTE_S.indexOf('private async lock('), DISPUTE_S.indexOf('/** The booking, reached through'));
  assert.doesNotMatch(lock, /status !== |LIVE\.includes/);
  assert.match(lock, /DISPUTE_NOT_FOUND/);
  assert.equal(disputeIsLive('resolved'), false);
  assert.equal(disputeIsLive('open'), true);
  assert.match(DISPUTES, /\{isLive\(c\.status\) \? \(\n\s+<TakeCase/);
  // The same judgement the page already makes elsewhere: a closed dispute offers only "reopen".
  assert.deepEqual(movesFor('resolved'), ['reopen']);
});

// ---------- permissions ----------

test('both routes are support and finance only, and the panel matches exactly', () => {
  for (const [controller, prefix] of [[DISPUTE_C, "@Controller('v1/admin/dispute-cases')"], [RISK_C, "@Controller('v1/admin/risk')"]] as const) {
    const guard = new RegExp(`@AdminRoles\\(([^)]*)\\)\\s*${prefix.replace(/[(){}/'$]/g, (c) => `\\${c}`)}`).exec(controller);
    assert.ok(guard, `the class guard moved on ${prefix}`);
    assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort(), ['finance', 'support']);
  }
  // Neither assign route overrides it or asks for a fresh code.
  for (const [controller, route] of [[DISPUTE_C, "@Post(':id/assign')"], [RISK_C, "@Post('cases/:id/assign')"]] as const) {
    const at = controller.indexOf(route);
    const own = controller.slice(controller.lastIndexOf('}', at), at);
    assert.doesNotMatch(own, /@AdminRoles/);
    assert.doesNotMatch(own, /@StepUp/);
  }
});

test('verifier sees neither control; super does, because the guard lets super through', () => {
  // admin-auth: `if (allowed && admin.role !== 'super' && !allowed.includes(admin.role)) throw`.
  // So including super is matching the backend, not widening it.
  const auth = backend('admin/admin-auth.ts');
  assert.match(auth, /if \(allowed && admin\.role !== 'super' && !allowed\.includes\(admin\.role\)\)/);
  assert.equal(canView('verifier', 'disputes'), false);
  assert.equal(canView('verifier', 'risk'), false);
  assert.equal(canView('support', 'disputes'), true);
  assert.equal(canView('finance', 'disputes'), true);
  assert.equal(canView('super', 'disputes'), true);
  // The risk control sits behind `risk.investigate`, held by exactly support, finance and super.
  assert.equal(can('support', 'risk.investigate'), true);
  assert.equal(can('finance', 'risk.investigate'), true);
  assert.equal(can('super', 'risk.investigate'), true);
  assert.equal(can('verifier', 'risk.investigate'), false);
});

// ---------- confirmation, duplicates, errors ----------

test('nothing is sent until the confirmation is accepted', () => {
  assert.equal(TAKE.match(/api\.post\b/g)?.length, 1, 'exactly one POST');
  assert.match(TAKE, /onConfirm=\{\(\) => api\.post\(path, assignBody\(me\.id\)\)\}/);
  assert.match(TAKE, /cancelLabel="Leave it"/);
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /result = await onConfirm\(text\.trim\(\)\);/);
});

test('a second submit cannot be fired while one is in flight', () => {
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /const \[busy, run\] = useBusy\(\);/);
  assert.match(dialog, /busy=\{busy\}/);
  // A failed assign is shown inline and can be retried.
  assert.match(dialog, /setError\(describeError\(e\)\);/);
});

test('the two refusals these routes can produce have words', () => {
  // Reachable only if the signed-in admin was deactivated mid-session.
  assert.match(DISPUTE_S, /ADMIN_NOT_FOUND', 'That admin is not available\./);
  assert.match(RISK_S, /'Admin not found\.'/);
  assert.equal(ASSIGN_ERRORS.ADMIN_NOT_FOUND, 'Your admin account is no longer active. Sign in again.');
  assert.ok(ASSIGN_ERRORS.RISK_CASE_CLOSED.length > 0);
});

/** The `<TakeCase …/>` element in a file, so an assertion cannot drift onto another component. */
const takeBlock = (src: string) => {
  const at = src.indexOf('<TakeCase');
  assert.notEqual(at, -1, 'this screen no longer mounts TakeCase');
  return src.slice(at, src.indexOf('/>', at));
};

test('each case file wires its OWN assign route', () => {
  // Crossing them would assign a dispute through the risk route. The helpers being correct is not
  // enough — what matters is which one each screen hands over.
  assert.match(takeBlock(DISPUTES), /path=\{disputeAssignPath\(c\.id\)\}/);
  assert.doesNotMatch(takeBlock(DISPUTES), /riskAssignPath/);
  assert.match(takeBlock(RISK), /path=\{riskAssignPath\(c\.id\)\}/);
  assert.doesNotMatch(takeBlock(RISK), /disputeAssignPath/);
});

test('a successful take refreshes the case it was taken on', () => {
  assert.match(TAKE, /onDone=\{onDone\}/);
  assert.match(DISPUTES, /onDone=\{\(\) => \{\n\s+state\.reload\(\);\n\s+onChanged\(\);/);
  // Scoped to the TakeCase element: RiskView has other dialogs that also reload, so a loose match
  // would pass even with this one's handler emptied.
  assert.match(takeBlock(RISK), /onDone=\{\(\) => state\.reload\(\)\}/);
  // And the success line reports the server-side outcome in the admin's own terms.
  assert.match(TAKE, /successMessage=\{`Yours now\. The \$\{what\} is assigned to \$\{me\.email\}\.`\}/);
});

test('taking a case moves no status and notifies nobody', () => {
  assert.doesNotMatch(TAKE, /api\.(post|patch|put|delete)\([^)]*\/(resolve|reject|escalate|review|reopen|clear|investigate|action-taken)/);
  assert.match(TAKE, /no status moves, nobody is notified/);
  // The services agree: an event and an audit row, and nothing else.
  assert.match(DISPUTE_S, /await this\.log\(client, id, 'assigned'/);
  assert.match(RISK_S, /'assigned'/);
  assert.doesNotMatch(RISK_S.slice(RISK_S.indexOf('async assign('), RISK_S.indexOf('async note(')), /notify\(/);
});

// ---------- regression ----------

test('the dispute case file’s existing moves and notes are untouched', () => {
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/\$\{move\}`/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/note`/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/request-evidence`/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/resolve`/);
  assert.deepEqual(movesFor('open'), ['review', 'escalate', 'resolve', 'reject']);
});

test('the risk case file’s existing moves and tabs are untouched', () => {
  assert.match(RISK, /api\.post\(`\/v1\/admin\/risk\/cases\/\$\{c\.id\}\/\$\{move\}`/);
  assert.match(RISK, /api\.post\('\/v1\/admin\/risk\/scan'\)/);
  assert.match(RISK, /useApiQuery<RiskSubjectPage>\(SUBJECTS_PATH, subjectsQuery\(/);
  assert.deepEqual(MOVES_FOR.open, ['investigate', 'clear', 'action-taken']);
  assert.deepEqual(MOVES_FOR.cleared, []);
});

test('ADM-41b behaviour is unchanged by this work', () => {
  assert.deepEqual(schedulePatch({ mode: 'keep' }), {});
  assert.deepEqual(schedulePatch({ mode: 'clear' }), { scheduledAt: null });
  assert.deepEqual(createSchedule({ mode: 'draft' }), {});
});
