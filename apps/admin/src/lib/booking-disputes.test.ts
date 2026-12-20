// ADM-29b — opening a dispute case from the booking it is about.
//
// Everything asserted here comes from `apps/backend/src/disputes/disputes.controller.ts:23-30,
// 80-101`, `disputes.service.ts:95-140, 445-477` and the unique indexes in migration
// `20261126000001_admin_operations.sql:162-165` — not from the panel's existing types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  bookingDisputesQuery, DISPUTE_KIND_LABELS, DISPUTE_KINDS, DISPUTE_ERRORS, EMPTY_OPEN, isDisputeKind, isLive,
  liveCasesOn, movesFor, OPEN_DETAILS, OPEN_MAX_PAISE, OPEN_MIN_PAISE, OPEN_SUBJECT, openDisputeErrors,
  openDisputePath, toOpenBody, type DisputeCase, type OpenDisputeForm,
} from './dispute-cases.ts';
import { rupeesToPaise } from './money.ts';
import { canView } from './roles.ts';
import { askErrors, EMPTY_ASK } from './refund-requests.ts';
import { canEditBroadcast, hasDeliveryLog } from './broadcasts.ts';
import { canSeeActivity } from './activity.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const CONTROLLER = backend('disputes/disputes.controller.ts');
const SERVICE = backend('disputes/disputes.service.ts');
const MIGRATION = readFileSync(join(here, '..', '..', '..', '..', 'database', 'migrations', '20261126000001_admin_operations.sql'), 'utf8').split('\r\n').join('\n');
const VIEW = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingDisputes.tsx'));
const DETAIL = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingDetailView.tsx'));

const B = '11111111-1111-4111-8111-111111111111';
const form = (over: Partial<OpenDisputeForm> = {}): OpenDisputeForm => ({
  kind: 'service', subject: 'Vendor never arrived', details: 'Customer called; nobody came to the venue.', amount: '',
  ...over,
});
const kase = (over: Partial<DisputeCase> = {}): DisputeCase => ({
  id: 'd1', bookingId: B, kind: 'service', status: 'open', subject: 'Vendor never arrived',
  raisedByRole: 'customer', amountPaise: null, createdAt: '2026-12-19T09:00:00.000Z',
  ...over,
} as DisputeCase);

// ---------- the request ----------

test('the case is opened on the documented booking-scoped path', () => {
  assert.equal(openDisputePath(B), `/v1/admin/dispute-cases/bookings/${B}`);
  assert.match(CONTROLLER, /@Post\('bookings\/:bookingId'\)/);
  assert.match(CONTROLLER, /open\(@Admin\(\) admin: AdminContext, @Param\('bookingId', ParseUUIDPipe\)/);
});

test('a malformed booking id never leaves the panel as a request', () => {
  // `:bookingId` is a ParseUUIDPipe, so a bad id is a 400; the route is only ever built from the
  // booking the page is already showing.
  assert.match(VIEW, /openDisputePath\(bookingId\)/);
  assert.match(DETAIL, /<BookingDisputes bookingId=\{b\.id\} role=\{role\} \/>/);
  assert.match(CONTROLLER, /ParseUUIDPipe/);
});

test('the body is exactly OpenDisputeDto’s required three, plus the optional amount', () => {
  assert.deepEqual(toOpenBody(form(), rupeesToPaise), {
    kind: 'service',
    subject: 'Vendor never arrived',
    details: 'Customer called; nobody came to the venue.',
  });
  assert.deepEqual(toOpenBody(form({ amount: '1500' }), rupeesToPaise).amountPaise, 150_000);
  // Trimmed, as the server trims before storing.
  assert.equal(toOpenBody(form({ subject: '  spaced  ' }), rupeesToPaise).subject, 'spaced');
  assert.match(SERVICE, /input\.subject\.trim\(\), input\.details\.trim\(\)/);
});

test('an empty amount is omitted, never sent as zero', () => {
  // `@IsOptional() @IsInt() @Min(1)` — a 0 would be a 400, and "no figure" is the normal case.
  assert.equal('amountPaise' in toOpenBody(form({ amount: '' }), rupeesToPaise), false);
  assert.equal('amountPaise' in toOpenBody(form({ amount: '   ' }), rupeesToPaise), false);
  assert.match(CONTROLLER, /@IsOptional\(\) @IsInt\(\) @Min\(1\) @Max\(MAX_PAISE\) amountPaise\?: number;/);
});

test('chargeId and damageReportId are never sent, because this screen has no real one', () => {
  const body = toOpenBody(form({ amount: '500' }), rupeesToPaise);
  assert.equal('chargeId' in body, false);
  assert.equal('damageReportId' in body, false);
  // The server would refuse a guess: each must belong to this booking.
  assert.match(SERVICE, /CHARGE_NOT_FOUND', 'That charge is not on this booking\./);
  assert.match(SERVICE, /REPORT_NOT_FOUND', 'That report is not on this booking\./);
});

// ---------- validation ----------

test('a kind must be chosen, and only the five the API declares', () => {
  assert.deepEqual([...DISPUTE_KINDS], ['charge', 'damage', 'service', 'payment', 'other']);
  assert.match(SERVICE, /export const DISPUTE_KINDS = \['charge', 'damage', 'service', 'payment', 'other'\] as const;/);
  assert.equal(EMPTY_OPEN.kind, '', 'no default: the DTO has none and neither should the screen');
  assert.notEqual(openDisputeErrors(EMPTY_OPEN, rupeesToPaise).kind, undefined);
  assert.notEqual(openDisputeErrors(form({ kind: 'refund' as never }), rupeesToPaise).kind, undefined);
  for (const kind of DISPUTE_KINDS) {
    assert.equal(isDisputeKind(kind), true);
    assert.equal(openDisputeErrors(form({ kind }), rupeesToPaise).kind, undefined);
    assert.ok(DISPUTE_KIND_LABELS[kind].length > 0, `${kind} needs words`);
  }
});

test('subject and details follow the DTO’s lengths', () => {
  assert.deepEqual(OPEN_SUBJECT, { min: 3, max: 200 });
  assert.deepEqual(OPEN_DETAILS, { min: 3, max: 4000 });
  assert.match(CONTROLLER, /@IsString\(\) @Length\(3, 200\) subject: string;/);
  assert.match(CONTROLLER, /@IsString\(\) @Length\(3, 4000\) details: string;/);
  assert.notEqual(openDisputeErrors(form({ subject: 'ab' }), rupeesToPaise).subject, undefined);
  assert.notEqual(openDisputeErrors(form({ subject: '  a  ' }), rupeesToPaise).subject, undefined, 'trimmed before counting');
  assert.notEqual(openDisputeErrors(form({ subject: 'x'.repeat(201) }), rupeesToPaise).subject, undefined);
  assert.equal(openDisputeErrors(form({ subject: 'x'.repeat(200) }), rupeesToPaise).subject, undefined);
  assert.notEqual(openDisputeErrors(form({ details: 'ab' }), rupeesToPaise).details, undefined);
  assert.notEqual(openDisputeErrors(form({ details: 'x'.repeat(4001) }), rupeesToPaise).details, undefined);
});

test('an amount is optional but must be sendable when given', () => {
  assert.equal(OPEN_MIN_PAISE, 1);
  assert.equal(OPEN_MAX_PAISE, 100_000_000);
  assert.equal(openDisputeErrors(form({ amount: '' }), rupeesToPaise).amount, undefined, 'optional');
  assert.equal(openDisputeErrors(form({ amount: '500' }), rupeesToPaise).amount, undefined);
  // An unreadable amount and an out-of-range one are different problems and get different words.
  // `null` has to be tested before the range: `null < 1` coerces to `0 < 1`, so a typo would
  // otherwise be reported as a number that is too small.
  assert.match(openDisputeErrors(form({ amount: 'abc' }), rupeesToPaise).amount ?? '', /in rupees/);
  assert.match(openDisputeErrors(form({ amount: '-5' }), rupeesToPaise).amount ?? '', /in rupees/);
  assert.match(openDisputeErrors(form({ amount: '2000000' }), rupeesToPaise).amount ?? '', /outside the range/, 'above @Max');
  assert.equal(openDisputeErrors(form({ amount: '1000000' }), rupeesToPaise).amount, undefined, 'exactly @Max');
  assert.match(CONTROLLER, /const MAX_PAISE = 100_000_000;/);
});

test('an empty form reports every missing field and cannot submit', () => {
  const e = openDisputeErrors(EMPTY_OPEN, rupeesToPaise);
  assert.notEqual(e.kind, undefined);
  assert.notEqual(e.subject, undefined);
  assert.notEqual(e.details, undefined);
  assert.equal(e.amount, undefined, 'an absent optional field is not an error');
  assert.match(VIEW, /const ready = Object\.keys\(problems\)\.length === 0;/);
  assert.match(VIEW, /disabled=\{!ready\}/);
});

// ---------- existing cases: warn, never block ----------

test('the server does NOT refuse a second case on the same booking', () => {
  // DISPUTE_EXISTS comes from two partial unique indexes keyed on charge_id and damage_report_id.
  // A booking-level case sends neither, so neither index applies. There is no uniqueness on
  // booking_id at all — and the screen must not pretend there is.
  assert.match(MIGRATION, /CREATE UNIQUE INDEX disputes_one_live_per_charge ON disputes \(charge_id\)/);
  assert.match(MIGRATION, /CREATE UNIQUE INDEX disputes_one_live_per_report ON disputes \(damage_report_id\)/);
  assert.doesNotMatch(MIGRATION, /CREATE UNIQUE INDEX \w+ ON disputes \(booking_id\)/);
  assert.match(VIEW, /Another can still be opened — the server does not refuse it/);
  // The warning must not disable the button.
  assert.doesNotMatch(VIEW, /disabled=\{!ready \|\| live\.length/);
  assert.doesNotMatch(VIEW, /live\.length > 0 \? null :/);
});

test('open cases on the booking are listed as a warning', () => {
  const data = { items: [kase(), kase({ id: 'd2', status: 'resolved' }), kase({ id: 'd3', status: 'escalated' })] };
  assert.deepEqual(liveCasesOn(data).map((d) => d.id), ['d1', 'd3'], 'resolved is not live');
  assert.equal(isLive('open'), true);
  assert.equal(isLive('under_review'), true);
  assert.equal(isLive('escalated'), true);
  assert.equal(isLive('resolved'), false);
  assert.equal(isLive('rejected'), false);
  assert.deepEqual(liveCasesOn({ items: [] }), []);
  for (const bad of [undefined, null, {}, { items: 'no' }, { items: [null, 7] }]) {
    assert.deepEqual(liveCasesOn(bad), []);
  }
});

test('existing cases are read with the queue’s own filter, not a new route', () => {
  assert.deepEqual(bookingDisputesQuery(B), { bookingId: B, live: true });
  // Both fields have always been on ListQuery; only the screen never passed them.
  assert.match(CONTROLLER, /@IsOptional\(\) @IsUUID\(\) bookingId\?: string;/);
  assert.match(CONTROLLER, /@IsOptional\(\) @Type\(\(\) => Boolean\) @IsBoolean\(\) live\?: boolean;/);
  assert.match(VIEW, /useApiQuery<DisputeCasePage>\('\/v1\/admin\/dispute-cases', bookingDisputesQuery\(bookingId\)\)/);
  // And the conflict copy exists for the case where the server does refuse one.
  assert.equal(DISPUTE_ERRORS.DISPUTE_EXISTS, 'There is already an open dispute about this.');
  assert.match(SERVICE, /DISPUTE_EXISTS', 'There is already an open dispute about this\./);
});

// ---------- confirmation, duplicates, side effects ----------

test('nothing is sent until the confirmation is accepted', () => {
  assert.equal(VIEW.match(/api\.post\b/g)?.length, 1, 'exactly one POST in the file');
  assert.match(VIEW, /onConfirm=\{\(\) => api\.post<DisputeCase>\(openDisputePath\(bookingId\), toOpenBody\(form, rupeesToPaise\)\)\}/);
  assert.match(VIEW, /cancelLabel="Go back"/);
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /result = await onConfirm\(text\.trim\(\)\);/);
});

test('a second submit cannot be fired while one is in flight', () => {
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /const \[busy, run\] = useBusy\(\);/);
  assert.match(dialog, /busy=\{busy\}/);
  // The form is cleared on success, so the same case cannot be re-sent by pressing again.
  assert.match(VIEW, /setForm\(EMPTY_OPEN\);/);
});

test('the confirmation says that both sides are told, because they are', () => {
  // tellOtherSide: "Opened by the team: both sides hear" — a customer notification AND a vendor one.
  assert.match(SERVICE, /\/\/ Opened by the team: both sides hear\./);
  assert.match(SERVICE, /await notify\(q, b\.customer_id, kind, text, \{ bookingId \}, 'customer'\);/);
  assert.match(SERVICE, /await notify\(q, b\.vendor_user_id, kind, text, \{ bookingId \}, 'partner'\);/);
  assert.match(VIEW, /<b>The customer and the vendor are both notified straight away\.<\/b>/);
});

test('opening a case changes nothing else: no money, no state, no owner', () => {
  assert.doesNotMatch(VIEW, /api\.(post|patch|put|delete)[^\n]*\/(refund|approve|assign|resolve|reject|escalate|review)/i);
  assert.match(VIEW, /no money\s*\n?\s*moves, no booking state changes, and nobody is assigned to it/);
  // The assign and evidence routes are deliberately not called here.
  assert.doesNotMatch(VIEW, /\/assign|\/evidence/);
});

// ---------- the link out ----------

test('no deep link to a single case is invented, because no such route exists', () => {
  // The case file is a panel on /disputes opened by local state; there is no (panel)/disputes/[id].
  const queue = read(join('..', 'app', '(panel)', 'disputes', 'DisputeCases.tsx'));
  assert.match(queue, /onClick=\{\(\) => setOpen\(d\.id\)\}/);
  assert.doesNotMatch(VIEW, /href=\{`\/disputes\/\$\{/);
  assert.match(VIEW, /<Link href="\/disputes">Disputes queue<\/Link>/);
  // ...and the queue has no per-booking filter in its URL, which the copy admits.
  assert.doesNotMatch(queue, /params\.get\('bookingId'\)/);
  assert.match(VIEW, /it has no per-booking\s*\n?\s*filter/);
});

// ---------- permission gating ----------

test('the route is support and finance only, and the panel agrees', () => {
  const guard = /@AdminRoles\(([^)]*)\)\s*@Controller\('v1\/admin\/dispute-cases'\)/.exec(CONTROLLER);
  assert.ok(guard, 'the class guard moved');
  assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['support', 'finance']);
  // The route adds nothing of its own — no wider role, no step-up.
  const at = CONTROLLER.indexOf("@Post('bookings/:bookingId')");
  const own = CONTROLLER.slice(CONTROLLER.lastIndexOf('}', at), at);
  assert.doesNotMatch(own, /@AdminRoles/);
  assert.doesNotMatch(own, /@StepUp/);
  assert.equal(canView('support', 'disputes'), true);
  assert.equal(canView('finance', 'disputes'), true);
  assert.equal(canView('super', 'disputes'), true);
  assert.equal(canView('verifier', 'disputes'), false);
  assert.match(DETAIL, /\{canView\(role, 'disputes'\) \? <BookingDisputes bookingId=\{b\.id\} role=\{role\} \/> : null\}/);
});

// ---------- loading and error wiring (source-level, not rendered) ----------

test('loading and error states are delegated to the shared QueryView', () => {
  assert.match(VIEW, /<QueryView state=\{state\}/);
  const ui = read(join('..', 'components', 'ui.tsx'));
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
  // A successful open reloads this section's own query.
  assert.match(VIEW, /onDone=\{\(\) => \{[\s\S]*state\.reload\(\);/);
});

// ---------- regression ----------

test('the global dispute queue and its moves are untouched', () => {
  const queue = read(join('..', 'app', '(panel)', 'disputes', 'DisputeCases.tsx'));
  assert.match(queue, /useApiQuery<DisputeCasePage>\('\/v1\/admin\/dispute-cases'/);
  assert.match(queue, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/\$\{move\}`/);
  assert.match(queue, /api\.post\(`\/v1\/admin\/dispute-cases\/\$\{c\.id\}\/resolve`/);
  assert.deepEqual(movesFor('open'), ['review', 'escalate', 'resolve', 'reject']);
  assert.deepEqual(movesFor('resolved'), ['reopen']);
  assert.deepEqual(movesFor('rejected'), ['reopen']);
});

test('ADM-41, ADM-22b and ADM-07 behaviour is unchanged by this work', () => {
  assert.equal(canEditBroadcast('sent'), false);
  assert.equal(hasDeliveryLog('draft'), false);
  assert.notEqual(askErrors(EMPTY_ASK, 10_000).amount, undefined);
  assert.equal(canSeeActivity('support'), false);
});
