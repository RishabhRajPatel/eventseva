// ADM-30c — written evidence on a dispute.
// ADM-32b — a note on a risk case.
//
// Two small features in one file because they are each other's contrast: one goes on a record the
// customer and the vendor both read, the other on a record only the team can ever see. Getting
// them the wrong way round is the failure that matters, so they are tested together.
//
// From `disputes.controller.ts:47-50, 114-118`, `disputes.service.ts:225-242, 295-320`,
// `risk.controller.ts:45-47, 89-93` and `risk.service.ts:426-433`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  canAddEvidence, DISPUTE_ERRORS, DISPUTE_STATUSES, disputeEvidencePath, EVIDENCE_NOTE_MAX, evidenceError, isLive,
  toEvidenceBody,
} from './dispute-cases.ts';
import { CASE_STATUSES, RISK_NOTE, riskNoteError, riskNotePath, toRiskNoteBody, type CaseStatus } from './risk.ts';
import { can, canView } from './roles.ts';
import { assignBody, ownershipOf } from './case-ownership.ts';
import { schedulePatch } from './broadcasts.ts';
import { canSeeActivity } from './activity.ts';
import { performancePath } from './revenue.ts';
import { effectiveQuery, toBulkBody, EMPTY_BULK_FORM } from './commission.ts';
import { coverageBody } from './city-coverage.ts';
import { bookingRefundsPath } from './refund-requests.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const D_CTRL = backend('disputes/disputes.controller.ts');
const D_SVC = backend('disputes/disputes.service.ts');
const R_CTRL = backend('risk/risk.controller.ts');
const R_SVC = backend('risk/risk.service.ts');
const DISPUTES = read(join('..', 'app', '(panel)', 'disputes', 'DisputeCases.tsx'));
const RISK = read(join('..', 'app', '(panel)', 'risk', 'RiskView.tsx'));

const ID = '11111111-1111-4111-8111-111111111111';

/**
 * Source with comments removed. These dialogs EXPLAIN themselves — the evidence one points the
 * reader at the internal-note control, and the risk one has a comment about internality — so a
 * bare text search finds the explanation and reports it as the violation.
 */
const code = (src: string) => src.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '').replace(/^\s*\/\/.*$/gm, '');

/** The `<FormDialog>` for a given title, so an assertion cannot drift onto a sibling dialog. */
const dialog = (src: string, title: string) => {
  const at = src.indexOf(`title="${title}"`);
  assert.notEqual(at, -1, `no dialog titled "${title}"`);
  return src.slice(at, src.indexOf('</FormDialog>', at));
};

// ====================================================== ADM-30c: dispute written evidence

test('evidence is posted to the documented route', () => {
  assert.equal(disputeEvidencePath(ID), `/v1/admin/dispute-cases/${ID}/evidence`);
  assert.match(D_CTRL, /@Post\(':id\/evidence'\)/);
  assert.match(D_CTRL, /evidence\(@Admin\(\) admin: AdminContext, @Param\('id', ParseUUIDPipe\) id: string, @Body\(\) body: EvidenceDto\)/);
});

test('text-only evidence is supported by the server, not assumed by the screen', () => {
  // Both DTO fields are optional; the service refuses only when BOTH are missing.
  assert.match(D_CTRL, /@IsOptional\(\) @IsArray\(\) @IsString\(\{ each: true \}\) @MaxLength\(255, \{ each: true \}\) photoIds\?: string\[\];/);
  assert.match(D_CTRL, /@IsOptional\(\) @IsString\(\) @MaxLength\(4000\) note\?: string;/);
  assert.match(D_SVC, /if \(!photos\.length && !note\) throw new AppError\('VALIDATION', 'Add a photo or write something\.'/);
  // ...and a note on its own takes the no-photos branch.
  assert.match(D_SVC, /INSERT INTO dispute_evidence \(dispute_id, role, note, uploaded_by\)/);
});

test('the body carries a note and nothing else — no photoIds, not even empty', () => {
  assert.deepEqual(toEvidenceBody('The vendor emailed a receipt.'), { note: 'The vendor emailed a receipt.' });
  assert.deepEqual(Object.keys(toEvidenceBody('x')), ['note']);
  assert.equal(toEvidenceBody('  trimmed  ').note, 'trimmed', 'the service trims too');
  assert.match(D_SVC, /const note = body\.note\?\.trim\(\) \|\| null;/);
});

test('the evidence note has NO minimum length, unlike the risk note next door', () => {
  // `note` is @IsOptional @IsString @MaxLength(4000) and nothing more. The floor is the service's
  // own: non-empty once trimmed. Borrowing the risk note's 3 would refuse what the server accepts.
  assert.equal(EVIDENCE_NOTE_MAX, 4000);
  assert.equal(evidenceError('ab'), null, 'two characters is acceptable here');
  assert.equal(evidenceError('x'), null);
  assert.notEqual(RISK_NOTE.min, 1);
  assert.doesNotMatch(D_CTRL.slice(D_CTRL.indexOf('class EvidenceDto'), D_CTRL.indexOf('class RequestEvidenceDto')), /@Length\(/);
});

test('an empty or over-long statement is refused before the request', () => {
  assert.match(evidenceError('') ?? '', /cannot be empty/);
  assert.match(evidenceError('    ') ?? '', /cannot be empty/, 'whitespace is empty once trimmed');
  assert.match(evidenceError('x'.repeat(4001)) ?? '', /4000 characters at most/);
  assert.equal(evidenceError('x'.repeat(4000)), null);
  assert.match(dialog(DISPUTES, 'Add written evidence'), /valid=\{evidenceError\(evidence\) === null\}/);
});

test('evidence can only be added while the dispute is live — enforced by the server', () => {
  assert.match(D_SVC, /if \(!LIVE\.includes\(d\.status\)\) \{/);
  assert.match(D_SVC, /DISPUTE_CLOSED', 'This dispute has been decided; nothing more can be added\./);
  for (const status of DISPUTE_STATUSES) {
    assert.equal(canAddEvidence(status), isLive(status), `${status} must follow isLive`);
  }
  assert.equal(canAddEvidence('resolved'), false);
  assert.equal(canAddEvidence('open'), true);
  assert.match(DISPUTES, /\{canAddEvidence\(c\.status\) \? \(/);
  // And the refusal has words if somebody decides the case while the dialog is open.
  assert.equal(DISPUTE_ERRORS.DISPUTE_CLOSED, 'This dispute has been decided; nothing more can be added.');
  assert.match(dialog(DISPUTES, 'Add written evidence'), /describeError=\{\(e\) => \(isApiError\(e\) \? \(DISPUTE_ERRORS\[e\.code\] \?\? null\) : null\)\}/);
});

test('EVIDENCE IS VISIBLE TO BOTH PARTIES, and the screen says so', () => {
  // The distinction this feature rests on: in `get()`, events are filtered for a non-admin viewer
  // and evidence is NOT filtered at all.
  assert.match(D_SVC, /FROM dispute_events WHERE dispute_id = \$1 \$\{isAdmin \? '' : 'AND NOT internal'\}/);
  const ev = D_SVC.slice(D_SVC.indexOf('const evidence = await this.db.query('), D_SVC.indexOf('return { ...rest, events: events.rows'));
  assert.match(ev, /FROM dispute_evidence WHERE dispute_id = \$1 ORDER BY created_at/);
  assert.doesNotMatch(ev, /internal|isAdmin/, 'evidence carries no viewer filter');
  assert.match(dialog(DISPUTES, 'Add written evidence'), /<b>Both the customer and the vendor can read this\.<\/b>/);
});

test('the evidence route is not the note route, and neither is reused for the other', () => {
  const d = dialog(DISPUTES, 'Add written evidence');
  assert.match(d, /api\.post\(disputeEvidencePath\(c\.id\), toEvidenceBody\(evidence\)\)/);
  // The prose points the reader at the note control on purpose; what must not happen is a CALL to
  // it, or an `internal` flag riding along in the body.
  assert.doesNotMatch(d, /api\.post\([^)]*\/note`/);
  assert.doesNotMatch(d, /internal:|internal \}/);
  assert.equal(d.match(/api\.post\b/g)?.length, 1);
  // The internal-note dialog is still there, still separate, still offering the internal flag.
  const n = dialog(DISPUTES, 'Add a note');
  assert.match(n, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/note`, \{ note: note\.trim\(\), internal \}\)/);
  assert.match(n, /Internal notes are never shown to the customer or the vendor\./);
});

test('no photo upload, file picker or signer is introduced', () => {
  const d = dialog(DISPUTES, 'Add written evidence');
  assert.doesNotMatch(d, /photoIds|type="file"|uploads\/sign|Cloudinary/i);
  assert.match(d, /Text only\./);
  // The only admin signer is inspiration's, and it is super-only — not usable here.
  const discovery = backend('discovery/discovery.controller.ts');
  assert.match(discovery, /@Post\('uploads\/sign'\)/);
  const media = backend('media/media.controller.ts');
  assert.match(media, /@UseGuards\(AuthGuard, PartnerAppGuard\)/);
});

test('adding evidence notifies nobody', () => {
  const add = D_SVC.slice(D_SVC.indexOf('async addEvidence('), D_SVC.indexOf('// ------------------------------------------------------------------ deciding'));
  assert.doesNotMatch(add, /notify\(|tellOtherSide\(/);
  assert.match(dialog(DISPUTES, 'Add written evidence'), /Nobody is notified/);
});

// ====================================================== ADM-32b: risk case note

test('a risk note is posted to the documented route', () => {
  assert.equal(riskNotePath(ID), `/v1/admin/risk/cases/${ID}/note`);
  assert.match(R_CTRL, /@Post\('cases\/:id\/note'\)/);
  assert.match(R_CTRL, /return this\.risk\.note\(admin\.adminId, id, body\.note\);/);
});

test('the risk note body is the DTO’s single required field', () => {
  assert.deepEqual(toRiskNoteBody('Checked the card fingerprints.'), { note: 'Checked the card fingerprints.' });
  assert.deepEqual(Object.keys(toRiskNoteBody('xxx')), ['note']);
  assert.equal(toRiskNoteBody('  spaced  ').note, 'spaced');
  assert.match(R_CTRL, /class NoteDto \{\n\s+@IsString\(\) @Length\(3, 4000\) note: string;\n\}/);
});

test('the risk note requires 3–4000 characters, counted after trimming', () => {
  assert.deepEqual({ ...RISK_NOTE }, { min: 3, max: 4000 });
  assert.match(riskNoteError('ab') ?? '', /at least 3/);
  assert.match(riskNoteError('  a  ') ?? '', /at least 3/, 'trimmed before counting');
  assert.equal(riskNoteError('abc'), null);
  assert.match(riskNoteError('x'.repeat(4001)) ?? '', /4000 characters at most/);
  assert.equal(riskNoteError('x'.repeat(4000)), null);
  assert.match(dialog(RISK, 'Add a note to this case'), /valid=\{riskNoteError\(note\) === null\}/);
});

test('A RISK NOTE IS INTERNAL BY CONSTRUCTION, and has no visibility flag to choose', () => {
  // The whole module is admin-only: both controllers are v1/admin/risk, and `risk_case_events`
  // is written and read nowhere else. There is no party to hide it from.
  assert.match(R_CTRL, /@Controller\('v1\/admin\/risk'\)/);
  assert.match(backend('risk/risk-scan.controller.ts'), /@Controller\('v1\/admin\/risk'\)/);
  const d = dialog(RISK, 'Add a note to this case');
  assert.match(d, /<b>Only the team can see this\.<\/b>/);
  // No control to choose with, and no flag in the body — the word may appear in the comment that
  // explains why neither exists.
  assert.doesNotMatch(code(d), /internal/i, 'no flag, because there is nothing to choose between');
  assert.doesNotMatch(d, /type="checkbox"/);
  assert.match(d, /toRiskNoteBody\(note\)/);
  // The dispute note DOES take one, which is the contrast.
  assert.match(D_CTRL, /@IsOptional\(\) @IsBoolean\(\) internal\?: boolean;/);
});

test('a CLOSED risk case still accepts a note — the server has no closed check here', () => {
  const note = R_SVC.slice(R_SVC.indexOf('async note('), R_SVC.indexOf('investigate(adminId'));
  assert.match(note, /SELECT id FROM risk_cases WHERE id = \$1/);
  assert.doesNotMatch(note, /closed_at IS NULL/, 'unlike assign(), which does have one');
  assert.match(R_SVC, /UPDATE risk_cases SET assigned_to = \$2 WHERE id = \$1 AND closed_at IS NULL/);
  // So the control is NOT behind isLive, and the dialog explains the case.
  assert.match(RISK, /\{investigate \? \(\n\s+<div className="btn-row">\n\s+<button type="button" className="btn" onClick=\{\(\) => \{ setNote\(''\); setNoting\(true\); \}\}>/);
  assert.match(dialog(RISK, 'Add a note to this case'), /This case is closed\. A note can still be added/);
});

test('a risk note changes no score, status or classification, and notifies nobody', () => {
  const note = R_SVC.slice(R_SVC.indexOf('async note('), R_SVC.indexOf('investigate(adminId'));
  assert.match(note, /INSERT INTO risk_case_events \(case_id, admin_id, event, note\) VALUES \(\$1, \$2, 'note', \$3\)/);
  assert.doesNotMatch(note, /notify\(|UPDATE risk_cases SET status|score/);
  const d = dialog(RISK, 'Add a note to this case');
  assert.match(d, /The score and the status do not change\./);
  assert.doesNotMatch(d, /band|score:|status:/i);
});

test('the risk note does not re-implement assignment', () => {
  const d = dialog(RISK, 'Add a note to this case');
  assert.doesNotMatch(d, /assign|adminId/i);
  // ADM-30b's control is still the only thing that assigns.
  assert.match(RISK, /<TakeCase/);
});

// ====================================================== both: confirmation, duplicates, refresh

test('neither form sends anything until its dialog is submitted', () => {
  for (const [src, title] of [[DISPUTES, 'Add written evidence'], [RISK, 'Add a note to this case']] as const) {
    assert.match(dialog(src, title), /onConfirm=\{\(\) => api\.post\(/);
  }
  const fd = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(fd, /await onConfirm\(\);/);
  assert.match(fd, /if \(!valid\) \{/, 'an invalid form cannot submit');
});

test('a second submit cannot be fired while one is in flight', () => {
  const fd = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(fd, /const \[busy, run\] = useBusy\(\);/);
  assert.match(fd, /aria-busy=\{busy \|\| undefined\}/);
  // Each dialog's text is cleared as it opens, so a reopened form cannot resend the last one.
  assert.match(DISPUTES, /onClick=\{\(\) => \{ setEvidence\(''\); setAdding\(true\); \}\}/);
  assert.match(RISK, /onClick=\{\(\) => \{ setNote\(''\); setNoting\(true\); \}\}/);
});

test('each success refreshes the record it was added to', () => {
  assert.match(dialog(DISPUTES, 'Add written evidence'), /onDone=\{reload\}/);
  assert.match(dialog(RISK, 'Add a note to this case'), /onDone=\{\(\) => state\.reload\(\)\}/);
  const fd = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(fd, /setError\(describe\?\.\(e\) \?\? describeError\(e\)\);/, 'a failure stays open for a retry');
});

// ---------- permissions ----------

test('both routes are support and finance only, with no per-route override', () => {
  for (const [ctrl, prefix, route] of [
    [D_CTRL, "@Controller('v1/admin/dispute-cases')", "@Post(':id/evidence')"],
    [R_CTRL, "@Controller('v1/admin/risk')", "@Post('cases/:id/note')"],
  ] as const) {
    const guard = new RegExp(`@AdminRoles\\(([^)]*)\\)\\s*${prefix.replace(/[(){}/'$]/g, (c) => `\\${c}`)}`).exec(ctrl);
    assert.ok(guard, `the class guard moved on ${prefix}`);
    assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort(), ['finance', 'support']);
    const at = ctrl.indexOf(route);
    const own = ctrl.slice(ctrl.lastIndexOf('}', at), at);
    assert.doesNotMatch(own, /@AdminRoles/);
    assert.doesNotMatch(own, /@StepUp/);
  }
  assert.equal(canView('support', 'disputes'), true);
  assert.equal(canView('finance', 'disputes'), true);
  assert.equal(canView('verifier', 'disputes'), false);
  // The risk control keeps the page's existing permission, which is the same three roles.
  assert.equal(can('support', 'risk.investigate'), true);
  assert.equal(can('finance', 'risk.investigate'), true);
  assert.equal(can('super', 'risk.investigate'), true);
  assert.equal(can('verifier', 'risk.investigate'), false);
});

test('no admin lookup is introduced by either feature', () => {
  for (const [src, title] of [[DISPUTES, 'Add written evidence'], [RISK, 'Add a note to this case']] as const) {
    assert.doesNotMatch(dialog(src, title), /admin_users|\/v1\/admin\/audit|useApiQuery/);
  }
});

// ---------- regression ----------

test('ADM-30b ownership is untouched', () => {
  assert.deepEqual(assignBody(ID), { adminId: ID });
  assert.equal(ownershipOf(null, ID), 'unassigned');
  assert.equal(ownershipOf(ID, ID), 'mine');
  assert.match(DISPUTES, /<TakeCase/);
  assert.match(RISK, /<TakeCase/);
});

test('the existing dispute timeline, evidence display and moves still work', () => {
  assert.match(DISPUTES, /\{\(c\.events \?\? \[\]\)\.map\(\(e\) => \(/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/\$\{move\}`/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/request-evidence`/);
  assert.match(DISPUTES, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/resolve`/);
});

test('the existing risk case functionality still works', () => {
  assert.match(RISK, /\{c\.events\.map\(\(e\) => \(/);
  assert.match(RISK, /api\.post\(`\/v1\/admin\/risk\/cases\/\$\{c\.id\}\/\$\{move\}`/);
  assert.match(RISK, /api\.post\('\/v1\/admin\/risk\/scan'\)/);
  assert.match(RISK, /useApiQuery<RiskSubjectPage>\(SUBJECTS_PATH, subjectsQuery\(/);
  for (const s of CASE_STATUSES) assert.ok((s as CaseStatus).length > 0);
});

test('ADM-07, ADM-13, ADM-22b, ADM-27, ADM-28, ADM-36 and ADM-41 are unchanged', () => {
  assert.equal(canSeeActivity('super'), true);
  assert.equal(canSeeActivity('support'), false);
  assert.equal(performancePath(ID), `/v1/admin/performance/${ID}`);
  assert.equal(bookingRefundsPath(ID), `/v1/admin/refund-requests/bookings/${ID}`);
  assert.deepEqual(toBulkBody({ ...EMPTY_BULK_FORM, vendorIds: [ID], value: '8' }), {
    scope: 'vendor', vendorIds: [ID], kind: 'percent', percent: 8,
  });
  assert.deepEqual(effectiveQuery(ID, ''), { vendorId: ID });
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.deepEqual(schedulePatch({ mode: 'keep' }), {});
});

test('the two features are not confusable: one is public to the parties, the other is not', () => {
  // The single most important difference, asserted directly against the two screens.
  assert.match(dialog(DISPUTES, 'Add written evidence'), /Both the customer and the vendor can read this/);
  assert.match(dialog(RISK, 'Add a note to this case'), /Only the team can see this/);
  assert.notEqual(disputeEvidencePath(ID), riskNotePath(ID));
});
