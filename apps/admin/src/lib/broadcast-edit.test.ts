// ADM-41 — editing a draft, and the delivery log after a send.
//
// Everything asserted here comes from `apps/backend/src/broadcasts/broadcasts.controller.ts:36-109`
// and `broadcasts.service.ts:163-193, 487-517`, not from the panel's existing types.
//
// **THE PREMISE CORRECTION THIS FEATURE RESTS ON:** `:id/recipients` is NOT a pre-send preview.
// `broadcast_recipients` rows are written by `send()`, so before a send the list is empty by
// construction. The pre-send audience is `:id/preview`, which the panel has always called. Several
// tests below pin that distinction, because getting it the other way round would put a column
// labelled "will reach" in front of numbers that only exist once it is too late to change them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  BROADCAST_ERRORS, BROADCAST_STATUSES, broadcastPath, canEditBroadcast, deliveryRows, deliveryState,
  deliveryTotals, EDITABLE_STATUSES, formFrom, hasDeliveryLog, isUnedited, RECIPIENTS_PAGE, recipientsPath,
  toUpdateBody, validate, type Broadcast, type BroadcastForm, type BroadcastStatus,
} from './broadcasts.ts';
import { canView } from './roles.ts';
import { askErrors, EMPTY_ASK } from './refund-requests.ts';
import { canSeeActivity } from './activity.ts';
import { ratingText } from './city-coverage.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const CONTROLLER = backend('broadcasts/broadcasts.controller.ts');
const SERVICE = backend('broadcasts/broadcasts.service.ts');
const VIEW = read(join('..', 'app', '(panel)', 'broadcasts', 'BroadcastsView.tsx'));
const EDIT = read(join('..', 'app', '(panel)', 'broadcasts', 'EditBroadcast.tsx'));
const LOG = read(join('..', 'app', '(panel)', 'broadcasts', 'DeliveryLog.tsx'));

/**
 * Source with comments removed.
 *
 * Needed because these files EXPLAIN the rules they follow — "scheduledAt is not sent", "this does
 * not mean delivered" — so a bare text search finds the explanation and reports it as the
 * violation. What matters is the code and the words a reader sees, not the notes to the next
 * developer.
 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const ID = '11111111-1111-4111-8111-111111111111';

const broadcast = (over: Partial<Broadcast> = {}): Broadcast => ({
  id: ID, titleEn: 'Monsoon offers', titleHi: 'मानसून ऑफ़र', bodyEn: 'Book early this season.', bodyHi: 'इस मौसम में जल्दी बुक करें।',
  audience: 'customers', status: 'draft', cityIds: [1, 2], categoryIds: [], scheduledAt: null, sentAt: null,
  recipients: 0, createdAt: '2026-12-18T09:00:00.000Z',
  ...over,
});

// ---------- paths and DTO ----------

test('both routes are addressed exactly as the controller declares them', () => {
  assert.equal(broadcastPath(ID), `/v1/admin/broadcasts/${ID}`);
  assert.equal(recipientsPath(ID), `/v1/admin/broadcasts/${ID}/recipients`);
  assert.match(CONTROLLER, /@Patch\(':id'\)/);
  assert.match(CONTROLLER, /@Get\(':id\/recipients'\)/);
});

test('the PATCH body carries only fields UpdateBroadcastDto declares', () => {
  const body = toUpdateBody(formFrom(broadcast()));
  assert.deepEqual(Object.keys(body).sort(), ['audience', 'bodyEn', 'bodyHi', 'categoryIds', 'cityIds', 'titleEn', 'titleHi']);
  // Every one of those is on the DTO.
  for (const field of Object.keys(body)) {
    assert.match(CONTROLLER.slice(CONTROLLER.indexOf('class UpdateBroadcastDto'), CONTROLLER.indexOf('class ListQuery')), new RegExp(`${field}\\?`), `${field} is not on UpdateBroadcastDto`);
  }
});

test('a content edit never sends scheduledAt, because its presence is itself an instruction', () => {
  // The service rewrites scheduled_at AND status only when the field is present:
  //   status = CASE WHEN $10 THEN (CASE WHEN $9 IS NULL THEN 'draft' ELSE 'scheduled' END) ELSE status END
  // So sending `scheduledAt: null` while fixing a typo would un-schedule a scheduled announcement.
  //
  // **Re-pointed by ADM-41b.** This used to assert the string `scheduledAt` appeared nowhere in
  // the edit dialog, which was true only while scheduling did not exist. The dialog now reads
  // `broadcast.scheduledAt` to show the current time and to seed the box. The INVARIANT is
  // unchanged and is what is asserted instead: the content body carries no scheduling field, and
  // the only thing that can add one is an explicit choice. See broadcast-schedule.test.ts.
  assert.equal('scheduledAt' in toUpdateBody(formFrom(broadcast({ scheduledAt: '2026-12-25T10:00:00.000Z', status: 'scheduled' }))), false);
  const lib = code(read(join('..', 'lib', 'broadcasts.ts')));
  assert.doesNotMatch(
    lib.slice(lib.indexOf('export function toUpdateBody'), lib.indexOf('export function isUnedited')),
    /scheduledAt/,
    'the body builder must never emit it',
  );
  assert.match(SERVICE, /status = CASE WHEN \$10 THEN \(CASE WHEN \$9::timestamptz IS NULL THEN 'draft' ELSE 'scheduled' END\) ELSE status END/);
  assert.match(SERVICE, /input\.scheduledAt !== undefined/);
});

test('the form is seeded from what the server currently holds', () => {
  const b = broadcast({ cityIds: [3, 4], categoryIds: [7] });
  assert.deepEqual(formFrom(b), {
    titleEn: 'Monsoon offers', titleHi: 'मानसून ऑफ़र', bodyEn: 'Book early this season.', bodyHi: 'इस मौसम में जल्दी बुक करें।',
    audience: 'customers', cityIds: [3, 4], categoryIds: [7],
  });
  // A detail response without bodies (the list shape omits them) must not seed `undefined`.
  const thin = formFrom({ ...b, bodyEn: undefined, bodyHi: undefined });
  assert.equal(thin.bodyEn, '');
  assert.equal(thin.bodyHi, '');
  // And the arrays are copies, so editing the form cannot mutate the loaded broadcast.
  const seeded = formFrom(b);
  seeded.cityIds.push(99);
  assert.deepEqual(b.cityIds, [3, 4]);
});

test('the body is trimmed, matching what the server stores', () => {
  const body = toUpdateBody({ ...formFrom(broadcast()), titleEn: '  spaced  ', bodyEn: '  text  ' });
  assert.equal(body.titleEn, 'spaced');
  assert.equal(body.bodyEn, 'text');
});

// ---------- which statuses may be edited ----------

test('editing is offered exactly for the statuses the server accepts', () => {
  assert.deepEqual([...EDITABLE_STATUSES], ['draft', 'scheduled']);
  assert.equal(canEditBroadcast('draft'), true);
  assert.equal(canEditBroadcast('scheduled'), true);
  for (const status of ['sending', 'sent', 'cancelled'] as BroadcastStatus[]) {
    assert.equal(canEditBroadcast(status), false, `${status} must not be editable`);
  }
  // Every status is accounted for.
  assert.equal(BROADCAST_STATUSES.length, 5);
  assert.match(SERVICE, /if \(before\.status !== 'draft' && before\.status !== 'scheduled'\) \{/);
  assert.match(SERVICE, /BROADCAST_STATE', 'Only a draft or a scheduled announcement can be edited\./);
});

test('a sent announcement offers no Edit button at all', () => {
  // The whole action row — Send, Edit, Cancel — is behind the same guard.
  assert.match(VIEW, /\{canEditBroadcast\(b\.status\) \? \(/);
  assert.match(VIEW, /onClick=\{\(\) => setEditing\(true\)\}/);
  // And if somebody else sends it while the dialog is open, the server's refusal has words.
  assert.equal(BROADCAST_ERRORS.BROADCAST_STATE, 'Only a draft or a scheduled announcement can be changed.');
  assert.match(EDIT, /describeError=\{describe\}/);
});

test('nothing to save is not a saveable state', () => {
  const b = broadcast();
  assert.equal(isUnedited(b, formFrom(b)), true);
  assert.equal(isUnedited(b, { ...formFrom(b), titleEn: 'Changed' }), false);
  assert.equal(isUnedited(b, { ...formFrom(b), audience: 'vendors' }), false);
  assert.equal(isUnedited(b, { ...formFrom(b), cityIds: [1] }), false, 'a removed city is a change');
  assert.equal(isUnedited(b, { ...formFrom(b), cityIds: [2, 1] }), true, 'order is not a change');
  assert.equal(isUnedited(b, { ...formFrom(b), categoryIds: [5] }), false);
  // Whitespace-only edits are not changes either, since the body is trimmed.
  assert.equal(isUnedited(b, { ...formFrom(b), titleEn: '  Monsoon offers  ' }), true);
  // Re-pointed by ADM-41b: `valid` gained a scheduling clause. What matters here is that an
  // unedited form still cannot be saved.
  assert.match(EDIT, /valid=\{Object\.keys\(errors\)\.length === 0 && !unchanged/);
});

// ---------- validation ----------

test('the edit form validates with the same rules as composing one', () => {
  const ok: BroadcastForm = formFrom(broadcast());
  assert.deepEqual(validate(ok), {});
  assert.notEqual(validate({ ...ok, titleEn: 'ab' }).titleEn, undefined, 'under 3 characters');
  assert.notEqual(validate({ ...ok, titleHi: '' }).titleHi, undefined, 'both languages are required');
  assert.notEqual(validate({ ...ok, bodyEn: 'x'.repeat(501) }).bodyEn, undefined);
  assert.notEqual(validate({ ...ok, bodyEn: 'see http://x.com' }).bodyEn, undefined, 'links must be https');
  assert.notEqual(validate({ ...ok, bodyEn: 'https://a.com https://b.com' }).bodyEn, undefined, 'at most one link');
  // Those mirror the DTO and the service's own checkContent.
  assert.match(CONTROLLER, /@IsOptional\(\) @IsString\(\) @Length\(3, 80\) titleEn\?: string;/);
  assert.match(CONTROLLER, /@IsOptional\(\) @IsString\(\) @Length\(3, 500\) bodyEn\?: string;/);
});

test('a duplicate submit cannot be fired while one is in flight', () => {
  const dialog = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(dialog, /const \[busy, run\] = useBusy\(\);/);
  assert.match(dialog, /aria-busy=\{busy \|\| undefined\}/);
  // And the one PATCH lives inside the dialog's onConfirm, aimed at this announcement and built
  // from the content body. ADM-41b merges a scheduling object in after it; the content half is
  // still `toUpdateBody(form)` and nothing else.
  assert.equal(EDIT.match(/api\.patch\b/g)?.length, 1);
  assert.match(EDIT, /onConfirm=\{\(\) => api\.patch\(broadcastPath\(broadcast\.id\), \{ \.\.\.toUpdateBody\(form\)/);
});

// ---------- the delivery log is NOT a preview ----------

test('recipients is a delivery log, written by the send — not a pre-send preview', () => {
  // The rows come from broadcast_recipients, which send() populates.
  assert.match(SERVICE, /FROM broadcast_recipients r/);
  assert.match(CONTROLLER, /\/\*\* Delivery results\. "Pushed" means the push left this server; see the service for why\. \*\//);
  // So the panel only asks once a send has happened.
  assert.equal(hasDeliveryLog('sent'), true);
  assert.equal(hasDeliveryLog('sending'), true);
  for (const status of ['draft', 'scheduled', 'cancelled'] as BroadcastStatus[]) {
    assert.equal(hasDeliveryLog(status), false, `${status} has no recipients rows yet`);
  }
  assert.match(VIEW, /\{hasDeliveryLog\(b\.status\) \? <DeliveryLog key=\{b\.id\} broadcastId=\{b\.id\} \/> : null\}/);
});

test('a panel holding its own state is keyed, so opening another record resets it', () => {
  // The bug this pins: DeliveryLog keeps `page` in component state. Without a `key`, closing
  // announcement A on page 3 and opening B left the page at 3, so B was asked for page 3 and came
  // back empty — an empty delivery log on a broadcast that has recipients.
  assert.match(VIEW, /\{open \? <Detail key=\{open\} id=\{open\}/, 'the detail panel must remount per announcement');
  assert.match(VIEW, /<DeliveryLog key=\{b\.id\} broadcastId=\{b\.id\} \/>/, 'the delivery log must remount per announcement');
  // Every other stateful panel in the panel already does this; they must not drift apart.
  const cities = read(join('..', 'app', '(panel)', 'cities', 'CitiesView.tsx'));
  assert.match(cities, /<CityCoverage key=\{coverageFor\.id\}/);
  assert.match(cities, /<CityLists key=\{listsFor\.id\}/);
  const perf = read(join('..', 'app', '(panel)', 'performance', 'PerformanceView.tsx'));
  assert.match(perf, /key=\{open\.id\}/);
});

test('isUnedited compares target lists as sorted sequences, not by presence alone', () => {
  // `length equal && every id present` calls [1,1,2] and [1,2,2] identical. Checkbox toggles
  // cannot produce a duplicate today, so this guards the comparison rather than a live path —
  // and city-coverage.ts already sorts, so the two must agree on what equal means.
  const b = broadcast({ cityIds: [1, 1, 2] });
  assert.equal(isUnedited(b, { ...formFrom(b), cityIds: [1, 2, 2] }), false, 'duplicates must not compare equal');
  assert.equal(isUnedited(b, { ...formFrom(b), cityIds: [2, 1, 1] }), true, 'order alone is still not a change');
  const c = broadcast({ categoryIds: [7, 7] });
  assert.equal(isUnedited(c, { ...formFrom(c), categoryIds: [7, 8] }), false);
  assert.equal(isUnedited(c, { ...formFrom(c), categoryIds: [7, 7] }), true);
});

test('the pre-send audience preview is untouched and still comes from :id/preview', () => {
  assert.match(VIEW, /useApiQuery<BroadcastPreview>\(`\/v1\/admin\/broadcasts\/\$\{id\}\/preview`\)/);
  assert.match(VIEW, /<h4>Who it reaches<\/h4>/);
  assert.match(VIEW, /<Fact label="Will be sent to">\{p\.counts\.reaches\}<\/Fact>/);
  // The two are different sections with different headings, so neither can be read as the other.
  assert.match(LOG, /<h4 id="delivery-log-title">What happened after it went out<\/h4>/);
});

test('nothing on the delivery log claims a message was delivered', () => {
  // The claims are the column headings and the per-row state labels. The page DOES contain the
  // word "delivered" — in the sentence that denies it — and that sentence is asserted below.
  const headings = /const COLS: Col\[\] = \[([\s\S]*?)\];/.exec(LOG)?.[1] ?? '';
  assert.doesNotMatch(headings, /delivered|received|reached/i);
  assert.doesNotMatch(code(LOG), /label="Delivered"|label="Received"/i);
  assert.match(LOG, /is not &ldquo;delivered&rdquo;/, 'the denial must be on screen, not only in a comment');
  assert.equal(deliveryState({ pushedAt: null, readAt: null }).label, 'In their inbox');
  assert.equal(deliveryState({ pushedAt: '2026-12-19T09:00:00.000Z', readAt: null }).label, 'Push sent');
  assert.equal(deliveryState({ pushedAt: '2026-12-19T09:00:00.000Z', readAt: '2026-12-19T10:00:00.000Z' }).label, 'Opened');
  // Opened wins even if the push is somehow unrecorded: a read is the stronger evidence.
  assert.equal(deliveryState({ pushedAt: null, readAt: '2026-12-19T10:00:00.000Z' }).label, 'Opened');
  assert.match(deliveryState({ pushedAt: '2026-12-19T09:00:00.000Z', readAt: null }).hint, /left this server/);
  // The service's own warning, which is where this screen's wording comes from. Matched on one
  // line because the comment wraps with a leading `*`.
  assert.match(SERVICE, /in a column called "delivered" would be the kind of number/);
  assert.match(SERVICE, /means the push left this server/);
});

// ---------- the delivery log's data ----------

test('the totals are the server’s, not counted from the page on screen', () => {
  // Page 2 of a 60-recipient send shows 25 rows; the totals must still read 60.
  const data = { items: Array.from({ length: 25 }, (_, i) => ({ userId: `u${i}`, name: 'A', language: 'en', createdAt: '2026-12-19T09:00:00.000Z', pushedAt: null, readAt: null })), page: 2, hasMore: true, totals: { total: 60, pushed: 58, read: 12 } };
  assert.deepEqual(deliveryTotals(data), { total: 60, pushed: 58, read: 12 });
  assert.equal(deliveryRows(data).length, 25);
  assert.notEqual(deliveryTotals(data).total, deliveryRows(data).length);
  assert.match(LOG, /<Fact label="Written to">\{totals\.total\}<\/Fact>/);
  assert.equal(RECIPIENTS_PAGE, 25);
  assert.match(SERVICE, /^const PAGE = 25;$/m);
});

test('a recipient row survives a missing name or language', () => {
  const [r] = deliveryRows({ items: [{ userId: 'u1', createdAt: '2026-12-19T09:00:00.000Z' }] });
  assert.equal(r.name, null, 'a deleted account leaves no name');
  assert.equal(r.language, '');
  assert.equal(r.pushedAt, null);
  assert.equal(r.readAt, null);
  assert.equal(deliveryRows({ items: [{ userId: 'u1', name: '   ' }] })[0].name, null);
});

test('an empty delivery log and a malformed payload are both safe', () => {
  assert.deepEqual(deliveryRows({ items: [] }), []);
  assert.deepEqual(deliveryTotals({ totals: { total: 0, pushed: 0, read: 0 } }), { total: 0, pushed: 0, read: 0 });
  for (const bad of [undefined, null, {}, { items: 'no' }, { items: [null, 2] }]) {
    assert.deepEqual(deliveryRows(bad), []);
    assert.deepEqual(deliveryTotals(bad), { total: 0, pushed: 0, read: 0 });
  }
  // Empty is decided on the server's total, not the page length.
  assert.match(LOG, /isEmpty=\{\(d\) => deliveryTotals\(d\)\.total === 0\}/);
});

test('the delivery log asks for one page at a time, the only query the route takes', () => {
  assert.match(LOG, /useApiQuery<Recipients>\(recipientsPath\(broadcastId\), page > 1 \? \{ page \} : \{\}\)/);
  const span = CONTROLLER.slice(CONTROLLER.indexOf("@Get(':id/recipients')"), CONTROLLER.indexOf('@Post()'));
  assert.match(span, /@Query\(\) q: PageQuery/);
  assert.match(CONTROLLER, /class PageQuery \{\n\s+@IsOptional\(\) @Type\(\(\) => Number\) @IsInt\(\) @Min\(1\) page\?: number;\n\}/);
});

// ---------- loading, error and retry (source-level, not rendered) ----------

test('loading, empty and error states are delegated to the shared QueryView', () => {
  assert.match(LOG, /<QueryView\b/);
  assert.match(LOG, /skeleton=\{<TableSkeleton cols=\{COLS\}/);
  assert.match(LOG, /empty=\{\s*<EmptyState/);
  const ui = read(join('..', 'components', 'ui.tsx'));
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
  // The edit dialog surfaces a failed save inline and lets the admin try again.
  const dialog = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(dialog, /setError\(describe\?\.\(e\) \?\? describeError\(e\)\);/);
});

// ---------- permission gating ----------

test('both routes are super-only, and the panel agrees', () => {
  const guard = /@AdminRoles\(([^)]*)\)\s*@Controller\('v1\/admin\/broadcasts'\)/.exec(CONTROLLER);
  assert.ok(guard, 'the class guard moved');
  assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['super']);
  for (const route of ["@Patch(':id')", "@Get(':id/recipients')"]) {
    const at = CONTROLLER.indexOf(route);
    assert.doesNotMatch(CONTROLLER.slice(CONTROLLER.lastIndexOf('}', at), at), /@AdminRoles/, `${route} must not widen the guard`);
    assert.doesNotMatch(CONTROLLER.slice(CONTROLLER.lastIndexOf('}', at), at), /@StepUp/, `${route} does not need a fresh code`);
  }
  assert.equal(canView('super', 'broadcasts'), true);
  for (const role of ['support', 'finance', 'verifier'] as const) {
    assert.equal(canView(role, 'broadcasts'), false);
  }
});

// ---------- regression: send, cancel, create ----------

test('sending still asks for a fresh 2FA code and is still irreversible', () => {
  assert.match(CONTROLLER, /@StepUp\(\)\n  @Post\(':id\/send'\)/);
  assert.match(VIEW, /onConfirm=\{\(\) => api\.post\(`\/v1\/admin\/broadcasts\/\$\{b\.id\}\/send`\)\}/);
  assert.match(VIEW, /title="Send this announcement\?"/);
  assert.match(VIEW, /cannot be taken back/);
  assert.equal(BROADCAST_ERRORS.STEP_UP_REQUIRED, 'Enter a fresh 2FA code before sending.');
});

test('create, cancel and the list are untouched', () => {
  // Re-pointed by ADM-41b: the create body now spreads an optional scheduling object after the
  // form. The create itself — same route, same form — is what this guards.
  assert.match(VIEW, /onConfirm=\{\(\) => api\.post\('\/v1\/admin\/broadcasts', \{ \.\.\.form/);
  assert.match(VIEW, /onConfirm=\{\(\) => api\.delete\(`\/v1\/admin\/broadcasts\/\$\{b\.id\}`\)\}/);
  assert.match(VIEW, /useApiQuery<BroadcastPage>\('\/v1\/admin\/broadcasts', \{ status, page \}\)/);
  assert.match(VIEW, /title="Write an announcement"/);
  // Exactly one of each verb on the page: no accidental second create or delete.
  assert.equal(VIEW.match(/api\.delete\b/g)?.length, 1);
  assert.equal(VIEW.match(/api\.post\b/g)?.length, 2, 'create and send');
  assert.equal(VIEW.match(/api\.patch\b/g) ?? null, null, 'the PATCH lives in EditBroadcast');
});

// ---------- regression: earlier Admin features ----------

test('ADM-22b, ADM-07 and ADM-36 behaviour is unchanged by this work', () => {
  assert.notEqual(askErrors(EMPTY_ASK, 10_000).amount, undefined);
  assert.equal(canSeeActivity('super'), true);
  assert.equal(canSeeActivity('finance'), false);
  assert.equal(ratingText('0.0', 0), '—');
});
