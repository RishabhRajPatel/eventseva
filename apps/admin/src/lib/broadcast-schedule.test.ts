// ADM-41b — when an announcement goes out.
//
// Taken from `broadcasts.controller.ts:25-45` (both DTOs carry `scheduledAt`), and
// `broadcasts.service.ts:146-193, 369-392` (create's truthiness rule, update's presence rule, and
// the sweep that dispatches or cancels).
//
// THE ONE SENTENCE THIS FILE EXISTS TO DEFEND: **omitting `scheduledAt` and sending it as `null`
// are different instructions**, and a text edit must send neither.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  BROADCAST_ERRORS, canClearSchedule, canEditBroadcast, createSchedule, formFrom, hasDeliveryLog, isUnedited,
  SCHEDULE_GRACE_MS, scheduleError, schedulePatch, STALE_AFTER_HOURS, toLocalInput, toScheduleIso, toUpdateBody,
  type Broadcast, type BroadcastStatus,
} from './broadcasts.ts';
import { canView } from './roles.ts';
import { openDisputeErrors, EMPTY_OPEN } from './dispute-cases.ts';
import { askErrors, EMPTY_ASK } from './refund-requests.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const CONTROLLER = backend('broadcasts/broadcasts.controller.ts');
const SERVICE = backend('broadcasts/broadcasts.service.ts');
const VIEW = read(join('..', 'app', '(panel)', 'broadcasts', 'BroadcastsView.tsx'));
const EDIT = read(join('..', 'app', '(panel)', 'broadcasts', 'EditBroadcast.tsx'));
const FIELDS = read(join('..', 'app', '(panel)', 'broadcasts', 'ScheduleFields.tsx'));

const broadcast = (over: Partial<Broadcast> = {}): Broadcast => ({
  id: 'b1', titleEn: 'Monsoon offers', titleHi: 'मानसून ऑफ़र', bodyEn: 'Book early.', bodyHi: 'जल्दी बुक करें।',
  audience: 'customers', status: 'draft', cityIds: [], categoryIds: [], scheduledAt: null, sentAt: null,
  recipients: 0, createdAt: '2026-12-18T09:00:00.000Z',
  ...over,
});

/** A fixed "now" so nothing in this file depends on the clock it runs on. */
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const future = () => toLocalInput(new Date(NOW + 48 * 3600_000).toISOString());
const past = () => toLocalInput(new Date(NOW - 48 * 3600_000).toISOString());

// ---------- the field is on both DTOs ----------

test('scheduledAt is declared on create and on update, identically', () => {
  assert.match(CONTROLLER, /class CreateBroadcastDto \{[\s\S]*?@IsOptional\(\) @IsDateString\(\) scheduledAt\?: string \| null;[\s\S]*?\}/);
  assert.match(CONTROLLER, /class UpdateBroadcastDto \{[\s\S]*?@IsOptional\(\) @IsDateString\(\) scheduledAt\?: string \| null;[\s\S]*?\}/);
});

// ---------- create ----------

test('creating without scheduling sends no scheduledAt at all', () => {
  assert.deepEqual(createSchedule({ mode: 'draft' }), {});
  assert.equal('scheduledAt' in createSchedule({ mode: 'draft' }), false);
  // The server reads a falsy value as a draft, so omitting says the same thing without relying on
  // the reader knowing that.
  assert.match(SERVICE, /input\.scheduledAt \? 'scheduled' : 'draft', input\.scheduledAt \?\? null/);
});

test('creating with a schedule sends the chosen moment as ISO 8601', () => {
  const body = createSchedule({ mode: 'set', at: '2026-12-25T10:00' });
  assert.ok(body.scheduledAt, 'the field must be present');
  assert.equal(body.scheduledAt, new Date('2026-12-25T10:00').toISOString());
  assert.match(body.scheduledAt!, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('an unreadable moment is never sent as a create field', () => {
  assert.deepEqual(createSchedule({ mode: 'set', at: 'nonsense' }), {});
  assert.deepEqual(createSchedule({ mode: 'set', at: '' }), {});
});

test('the compose form defaults to a draft, exactly as it behaved before', () => {
  assert.match(VIEW, /const \[later, setLater\] = useState\(false\);/);
  assert.match(VIEW, /createSchedule\(later \? \{ mode: 'set', at \} : \{ mode: 'draft' \}\)/);
  assert.match(VIEW, /confirmLabel=\{later \? 'Schedule it' : 'Save as a draft'\}/);
});

// ---------- edit: the three-way instruction ----------

test('keeping the schedule sends NO scheduledAt key — the whole point', () => {
  const patch = schedulePatch({ mode: 'keep' });
  assert.deepEqual(patch, {});
  assert.equal('scheduledAt' in patch, false, 'present-and-undefined is not the same as absent');
  // Merged into a text edit, the key still must not appear.
  const body = { ...toUpdateBody(formFrom(broadcast({ scheduledAt: '2026-12-25T04:30:00.000Z', status: 'scheduled' }))), ...patch };
  assert.equal('scheduledAt' in body, false);
  // Because the server keys on presence alone.
  assert.match(SERVICE, /input\.scheduledAt !== undefined/);
});

test('setting a schedule sends the moment; clearing sends an explicit null', () => {
  const set = schedulePatch({ mode: 'set', at: '2026-12-25T10:00' });
  assert.equal(set.scheduledAt, new Date('2026-12-25T10:00').toISOString());
  const cleared = schedulePatch({ mode: 'clear' });
  assert.equal('scheduledAt' in cleared, true);
  assert.equal(cleared.scheduledAt, null);
  // null is what turns it back into a draft; a date is what schedules it.
  assert.match(SERVICE, /CASE WHEN \$9::timestamptz IS NULL THEN 'draft' ELSE 'scheduled' END/);
});

test('an unreadable moment degrades to keeping, never to clearing', () => {
  // The dangerous failure would be falling through to `{ scheduledAt: null }` and unscheduling.
  assert.deepEqual(schedulePatch({ mode: 'set', at: 'nonsense' }), {});
  assert.deepEqual(schedulePatch({ mode: 'set', at: '' }), {});
});

test('a text edit cannot move or clear the schedule', () => {
  // `toUpdateBody` still emits no scheduling field of its own, and the dialog defaults to keep.
  assert.equal('scheduledAt' in toUpdateBody(formFrom(broadcast({ scheduledAt: '2026-12-25T04:30:00.000Z' }))), false);
  assert.match(EDIT, /useState<ScheduleChoice\['mode'\]>\('keep'\)/);
  assert.match(EDIT, /\{ \.\.\.toUpdateBody\(form\), \.\.\.schedulePatch\(choice\) \}/);
  // "Leave it as it is" is the first radio and starts checked.
  const fieldset = EDIT.slice(EDIT.indexOf('<legend>When it goes out</legend>'), EDIT.indexOf('</fieldset>', EDIT.indexOf('<legend>When it goes out</legend>')));
  assert.ok(fieldset.indexOf("checked={mode === 'keep'}") < fieldset.indexOf("checked={mode === 'set'}"), 'keep comes first');
});

test('clearing is only offered when there is a schedule to clear', () => {
  assert.equal(canClearSchedule(broadcast({ status: 'scheduled', scheduledAt: '2026-12-25T04:30:00.000Z' })), true);
  assert.equal(canClearSchedule(broadcast({ status: 'draft', scheduledAt: '2026-12-25T04:30:00.000Z' })), true);
  assert.equal(canClearSchedule(broadcast({ status: 'draft', scheduledAt: null })), false);
  assert.match(EDIT, /\{canClearSchedule\(broadcast\) \? \(/);
});

test('changing only the schedule is still something to save', () => {
  const b = broadcast();
  // The form text is untouched, but the mode is not `keep`, so Save must be enabled.
  assert.equal(isUnedited(b, formFrom(b)), true, 'the text alone is unchanged');
  assert.match(EDIT, /const unchanged = isUnedited\(broadcast, form\) && mode === 'keep';/);
});

// ---------- time, timezone and ISO ----------

test('a datetime-local value becomes ISO 8601 on the browser’s clock', () => {
  const local = '2026-12-25T10:00';
  assert.equal(toScheduleIso(local), new Date(local).toISOString());
  // The same two steps the commission forms already use for effectiveFrom and at.
  const commission = read(join('..', 'lib', 'commission.ts'));
  assert.match(commission, /new Date\(f\.effectiveFrom\)\.toISOString\(\)/);
});

test('a round trip through the input box keeps the same instant', () => {
  const iso = '2026-12-25T04:30:00.000Z';
  const local = toLocalInput(iso);
  assert.match(local, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'no seconds, no zone — what the control accepts');
  // Back to an instant: equal to the original to the minute (the box has no seconds).
  assert.equal(Math.abs(Date.parse(toScheduleIso(local)!) - Date.parse(iso)), 0);
});

test('an absent or unreadable stored time gives an empty box, not a wrong one', () => {
  assert.equal(toLocalInput(null), '');
  assert.equal(toLocalInput(''), '');
  assert.equal(toLocalInput('not-a-date'), '');
  assert.equal(toScheduleIso('not-a-date'), null);
});

test('the timezone is named on screen, and the India time is shown beside it', () => {
  // datetime-local is on the browser's clock; every timestamp in the panel renders Asia/Kolkata.
  // An admin abroad must be able to see both.
  assert.match(FIELDS, /On \$\{browserZone\(\)\} — this computer’s clock\./);
  assert.match(FIELDS, /That is <b>\{formatDateTime\(iso, 'en'\)\}<\/b> in India/);
  const format = readFileSync(join(here, '..', '..', '..', '..', 'packages', 'app-shared', 'src', 'format.ts'), 'utf8');
  assert.match(format, /timeZone: 'Asia\/Kolkata'/);
});

// ---------- the past ----------

test('a past moment is refused, because the server would send it at once', () => {
  assert.match(scheduleError(past(), NOW) ?? '', /future/);
  assert.equal(scheduleError(future(), NOW), null);
  // The server does NOT check this: @IsDateString accepts any valid ISO string...
  assert.match(CONTROLLER, /@IsOptional\(\) @IsDateString\(\) scheduledAt\?: string \| null;/);
  // ...and the sweep sends everything already due.
  assert.match(SERVICE, /SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at <= \$1/);
});

test('the grace window matches the one the commission form allows', () => {
  assert.equal(SCHEDULE_GRACE_MS, 60_000);
  // Just inside the grace: still accepted, so a form open for a moment does not go stale.
  assert.equal(scheduleError(toLocalInput(new Date(NOW - 30_000).toISOString()), NOW), null);
  // Just outside it: refused.
  assert.notEqual(scheduleError(toLocalInput(new Date(NOW - 120_000).toISOString()), NOW), null);
});

test('an empty or unreadable moment is refused before the request', () => {
  assert.match(scheduleError('', NOW) ?? '', /Choose when/);
  assert.match(scheduleError('   ', NOW) ?? '', /Choose when/);
  assert.match(scheduleError('nonsense', NOW) ?? '', /not a real date/);
  // ...and the form cannot be submitted while it is wrong.
  assert.match(VIEW, /valid=\{Object\.keys\(errors\)\.length === 0 && whenProblem === null\}/);
  assert.match(EDIT, /valid=\{Object\.keys\(errors\)\.length === 0 && !unchanged && whenProblem === null\}/);
});

// ---------- what the screen must say ----------

test('the 24-hour cancellation and the rate limits are stated, not assumed', () => {
  assert.equal(STALE_AFTER_HOURS, 24);
  assert.match(SERVICE, /const STALE_AFTER_MS = 24 \* 60 \* 60 \* 1000;/);
  assert.match(SERVICE, /was more than \$\{STALE_AFTER_MS \/ 3_600_000\}h late; cancelled rather than sent/);
  assert.match(FIELDS, /cancels it instead of sending/);
  assert.match(FIELDS, /checked when it goes, so a scheduled one can still be refused then/);
  assert.equal(BROADCAST_ERRORS.BROADCAST_RATE_LIMIT, 'Enough announcements have gone out today. Try again tomorrow.');
  assert.equal(BROADCAST_ERRORS.BROADCAST_TOO_SOON, 'Another announcement went out a few minutes ago. Give people a moment.');
});

test('scheduling never claims a message was delivered or sent', () => {
  assert.match(FIELDS, /Nothing is delivered until it goes out/);
  assert.doesNotMatch(FIELDS, /has been sent|was delivered|they received/i);
  // And nothing in the scheduling path calls the send endpoint.
  assert.doesNotMatch(FIELDS, /api\./);
  const sendCalls = VIEW.match(/\/send`\)/g) ?? [];
  assert.equal(sendCalls.length, 1, 'the only send is still the Send button’s');
});

// ---------- statuses ----------

test('scheduling is offered only where the backend accepts an edit', () => {
  assert.equal(canEditBroadcast('draft'), true);
  assert.equal(canEditBroadcast('scheduled'), true);
  for (const status of ['sending', 'sent', 'cancelled'] as BroadcastStatus[]) {
    assert.equal(canEditBroadcast(status), false);
  }
  // The edit dialog — and therefore every scheduling control — is behind that one guard.
  assert.match(VIEW, /\{canEditBroadcast\(b\.status\) \? \(/);
  assert.match(SERVICE, /if \(before\.status !== 'draft' && before\.status !== 'scheduled'\) \{/);
  assert.equal(BROADCAST_ERRORS.BROADCAST_STATE, 'Only a draft or a scheduled announcement can be changed.');
});

test('a duplicate submit cannot be fired while one is in flight', () => {
  const dialog = read(join('..', 'components', 'FormDialog.tsx'));
  assert.match(dialog, /const \[busy, run\] = useBusy\(\);/);
  assert.match(dialog, /setError\(describe\?\.\(e\) \?\? describeError\(e\)\);/, 'a failed save is shown and can be retried');
  assert.equal(EDIT.match(/api\.patch\b/g)?.length, 1);
  assert.equal(VIEW.match(/api\.post\('\/v1\/admin\/broadcasts'/g)?.length, 1);
});

// ---------- regression: ADM-41 and the rest ----------

test('ADM-41’s editing, delivery log, send and cancel are unchanged', () => {
  assert.match(VIEW, /onConfirm=\{\(\) => api\.post\(`\/v1\/admin\/broadcasts\/\$\{b\.id\}\/send`\)\}/);
  assert.match(VIEW, /onConfirm=\{\(\) => api\.delete\(`\/v1\/admin\/broadcasts\/\$\{b\.id\}`\)\}/);
  assert.match(VIEW, /\{hasDeliveryLog\(b\.status\) \? <DeliveryLog key=\{b\.id\} broadcastId=\{b\.id\} \/> : null\}/);
  assert.match(VIEW, /useApiQuery<BroadcastPreview>\(`\/v1\/admin\/broadcasts\/\$\{id\}\/preview`\)/);
  assert.equal(hasDeliveryLog('draft'), false);
  assert.equal(hasDeliveryLog('sent'), true);
  assert.equal(canView('super', 'broadcasts'), true);
  assert.equal(canView('support', 'broadcasts'), false);
});

test('ADM-29b and ADM-22b behaviour is unchanged by this work', () => {
  assert.notEqual(openDisputeErrors(EMPTY_OPEN, () => null).kind, undefined);
  assert.notEqual(askErrors(EMPTY_ASK, 10_000).amount, undefined);
});
