// ADM-22b — one booking's refund requests and refunds.
//
// Everything here is taken from `apps/backend/src/refunds/refund-requests.controller.ts:20-71` and
// `refund-requests.service.ts:60-158`, not from the panel's existing types.
//
// THE RULE THE WHOLE FEATURE OBEYS: **this creates a request and nothing else.** Money leaves at
// `:id/approve` — finance-only, `@StepUp()` — which no code added for ADM-22b calls. Several tests
// below exist only to keep that true.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  ASK_MAX_PAISE, ASK_MIN_PAISE, ASK_REASON, askErrors, bookingHistory, bookingRefundsPath, EMPTY_ASK,
  hasLiveRequest, isOverdrawn, isPending, refundableFor, REFUND_REQUEST_STATUS, REFUND_REQUEST_STATUSES,
  toAskBody, wasExisting, type AskForm, type RefundRequest,
} from './refund-requests.ts';
import { refundFormErrors } from './money.ts';
import { canView } from './roles.ts';
import { subjectsQuery } from './risk.ts';
import { canSeeActivity } from './activity.ts';
import { coverageBody, ratingText } from './city-coverage.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').split('\r\n').join('\n');
const backend = (p: string) => readFileSync(join(here, '..', '..', '..', 'backend', 'src', p), 'utf8').split('\r\n').join('\n');
const CONTROLLER = backend('refunds/refund-requests.controller.ts');
const SERVICE = backend('refunds/refund-requests.service.ts');

const B = '11111111-1111-4111-8111-111111111111';

const req = (over: Partial<RefundRequest> = {}): RefundRequest => ({
  id: 'r1', bookingId: B, disputeId: null, requestedByRole: 'customer', reason: 'Vendor never arrived',
  amountPaise: 250_000, fromVendorPayout: false, status: 'pending', decidedAt: null, decisionNote: null,
  refundId: null, processedAt: null, lastError: null, createdAt: '2026-12-18T09:00:00.000Z',
  ...over,
});

const history = (over: Record<string, unknown> = {}) => ({
  requests: [req()],
  refunds: [{ id: 'f1', amountPaise: 50_000, reason: 'cancelled_by_vendor', status: 'sent', createdAt: '2026-12-10T09:00:00.000Z', processedAt: '2026-12-10T09:05:00.000Z' }],
  capturedPaise: 500_000,
  refundedPaise: 50_000,
  refundablePaise: 450_000,
  bookingStatus: 'confirmed',
  ...over,
});

const form = (over: Partial<AskForm> = {}): AskForm => ({ ...EMPTY_ASK, amount: '1000', reason: 'Customer called', ...over });

// ---------- the GET ----------

test('the history is read from the documented booking-scoped path', () => {
  assert.equal(bookingRefundsPath(B), `/v1/admin/refund-requests/bookings/${B}`);
  assert.match(CONTROLLER, /@Get\('bookings\/:bookingId'\)/);
  // It takes no query at all — no page, no filter.
  const span = CONTROLLER.slice(CONTROLLER.indexOf("@Get('bookings/:bookingId')"), CONTROLLER.indexOf("@Post('bookings/:bookingId')"));
  assert.doesNotMatch(span, /@Query\(/);
});

test('every field the service returns is read, and the three amounts come straight through', () => {
  const h = bookingHistory(history());
  assert.equal(h.capturedPaise, 500_000);
  assert.equal(h.refundedPaise, 50_000);
  assert.equal(h.refundablePaise, 450_000);
  assert.equal(h.bookingStatus, 'confirmed');
  assert.equal(h.requests.length, 1);
  assert.equal(h.refunds.length, 1);
  // The server's shape is `{ requests, refunds, ...refundable }`.
  assert.match(SERVICE, /return \{ requests: rows, refunds: refunds\.rows, \.\.\.\(await this\.refundable\(this\.db, bookingId\)\) \};/);
});

test('the refundable amount is the server’s, never recomputed from the other two', () => {
  // A payload where captured - refunded does NOT equal refundable: if the panel did the sum
  // itself it would print 400000 and contradict the API it is quoting.
  const h = bookingHistory(history({ capturedPaise: 500_000, refundedPaise: 100_000, refundablePaise: 450_000 }));
  assert.equal(h.refundablePaise, 450_000);
  assert.notEqual(h.refundablePaise, h.capturedPaise - h.refundedPaise);
  // And the screen prints that field rather than an expression.
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /\{rupees\(data\.refundablePaise\)\}/);
  assert.doesNotMatch(view, /capturedPaise - |capturedPaise-/, 'no arithmetic on the server’s money');
});

test('an empty history is empty, and a malformed payload does not throw', () => {
  const empty = bookingHistory({ requests: [], refunds: [], capturedPaise: 0, refundedPaise: 0, refundablePaise: 0, bookingStatus: 'requested' });
  assert.deepEqual(empty.requests, []);
  assert.deepEqual(empty.refunds, []);
  assert.equal(empty.refundablePaise, 0);
  for (const bad of [undefined, null, {}, { requests: 'no', refunds: 7 }, { requests: [null, 3] }]) {
    const h = bookingHistory(bad);
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.refunds, []);
    assert.equal(h.capturedPaise, 0);
  }
});

// ---------- the POST body ----------

test('the body is exactly AskDto, with optional fields omitted rather than sent empty', () => {
  assert.deepEqual(toAskBody(form(), 'key-abcdefgh'), {
    amountPaise: 100_000,
    reason: 'Customer called',
    idempotencyKey: 'key-abcdefgh',
  });
  // fromVendorPayout only when it is actually on.
  assert.deepEqual(toAskBody(form({ fromVendorPayout: true }), 'key-abcdefgh').fromVendorPayout, true);
  assert.equal('fromVendorPayout' in toAskBody(form(), 'key-abcdefgh'), false);
  // The reason is trimmed, as the server trims it before storing.
  assert.equal(toAskBody(form({ reason: '  spaced  ' }), 'key-abcdefgh').reason, 'spaced');
  assert.match(SERVICE, /input\.reason\.trim\(\)/);
});

test('no disputeId is ever sent, because this screen cannot know a valid one', () => {
  assert.equal('disputeId' in toAskBody(form({ fromVendorPayout: true }), 'key-abcdefgh'), false);
  // The server would refuse a guess: it must belong to this booking.
  assert.match(SERVICE, /DISPUTE_NOT_FOUND', 'That dispute is not on this booking\./);
});

test('an idempotency key outside the DTO’s length is dropped rather than refused by the server', () => {
  assert.equal('idempotencyKey' in toAskBody(form(), 'short'), false, '@Length(8, 120)');
  assert.equal('idempotencyKey' in toAskBody(form(), 'x'.repeat(121)), false);
  assert.equal(toAskBody(form(), 'x'.repeat(120)).idempotencyKey, 'x'.repeat(120));
  assert.match(CONTROLLER, /@IsOptional\(\) @IsString\(\) @Length\(8, 120\) idempotencyKey\?: string;/);
});

test('rupees are converted to paise, which is what the DTO takes', () => {
  assert.equal(toAskBody(form({ amount: '499.50' }), 'key-abcdefgh').amountPaise, 49_950);
  assert.equal(toAskBody(form({ amount: '1,500' }), 'key-abcdefgh').amountPaise, 150_000);
  assert.match(CONTROLLER, /@IsInt\(\) @Min\(1\) @Max\(MAX_PAISE\) amountPaise: number;/);
});

// ---------- validation ----------

test('the form’s rules are AskDto’s, not the direct-refund form’s', () => {
  // This is the trap: `refundFormErrors` enforces ₹1 minimum and a 5–300 character reason for
  // POST /bookings/:id/refund. AskDto is 1 paisa and 3–500. Copying the other set would refuse
  // requests the server accepts.
  assert.equal(ASK_MIN_PAISE, 1);
  assert.equal(ASK_MAX_PAISE, 100_000_000);
  assert.deepEqual(ASK_REASON, { min: 3, max: 500 });
  assert.match(CONTROLLER, /@IsString\(\) @Length\(3, 500\) reason: string;/);
  assert.match(CONTROLLER, /const MAX_PAISE = 100_000_000;/);
  // A 3-character reason: refused by the refund form, accepted here.
  assert.equal(askErrors(form({ reason: 'Lat' }), 450_000).reason, undefined);
  assert.notEqual(refundFormErrors({ amount: '1000', reason: 'Lat' }, 450_000).reason, undefined);
});

test('an amount that is not a plain rupee figure is refused before the request', () => {
  for (const amount of ['', 'abc', '-5', '1.234', '₹', '1e3']) {
    assert.notEqual(askErrors(form({ amount }), 450_000).amount, undefined, `${amount} must be refused`);
  }
  assert.equal(askErrors(form({ amount: '4500' }), 450_000).amount, undefined);
});

test('more than the server says is refundable is caught before the 400', () => {
  // The ceiling is the SERVER's refundablePaise, not a number worked out here.
  assert.match(askErrors(form({ amount: '4501' }), 450_000).amount ?? '', /At most/);
  assert.equal(askErrors(form({ amount: '4500' }), 450_000).amount, undefined);
  // Zero refundable means nothing passes.
  assert.notEqual(askErrors(form({ amount: '1' }), 0).amount, undefined);
  assert.match(SERVICE, /REFUND_TOO_HIGH', `At most \$\{rupees\(left\.refundablePaise\)\} can still be refunded\./);
});

test('an amount above the DTO’s own maximum is refused even when the booking allows it', () => {
  // `@Max(100_000_000)` is a limit of the FIELD, not of the booking. A booking with more than
  // ₹10,00,000 still refundable would otherwise let the form send a number the server refuses —
  // the ceiling check alone does not cover it, because the ceiling is higher than the maximum.
  const huge = 500_000_000;
  assert.ok(huge > ASK_MAX_PAISE);
  assert.notEqual(askErrors(form({ amount: '2000000' }), huge).amount, undefined, '₹20,00,000 exceeds @Max');
  assert.equal(askErrors(form({ amount: '1000000' }), huge).amount, undefined, '₹10,00,000 is exactly @Max');
});

test('a reason outside 3–500 characters is refused', () => {
  assert.notEqual(askErrors(form({ reason: 'ab' }), 450_000).reason, undefined);
  assert.notEqual(askErrors(form({ reason: '  a  ' }), 450_000).reason, undefined, 'trimmed before counting');
  assert.notEqual(askErrors(form({ reason: 'x'.repeat(501) }), 450_000).reason, undefined);
  assert.equal(askErrors(form({ reason: 'x'.repeat(500) }), 450_000).reason, undefined);
});

test('an empty form reports both problems and never submits', () => {
  const e = askErrors(EMPTY_ASK, 450_000);
  assert.notEqual(e.amount, undefined);
  assert.notEqual(e.reason, undefined);
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /const ready = Object\.keys\(problems\)\.length === 0;/);
  assert.match(view, /disabled=\{!ready\}/);
});

// ---------- duplicates ----------

test('one live request per booking is the server’s rule, and the screen states it', () => {
  assert.equal(hasLiveRequest([req({ status: 'pending' })]), true);
  assert.equal(hasLiveRequest([req({ status: 'approved' })]), true, 'approved is still live — it has not been paid yet');
  assert.equal(hasLiveRequest([req({ status: 'rejected' })]), false);
  assert.equal(hasLiveRequest([req({ status: 'processed' })]), false);
  assert.equal(hasLiveRequest([req({ status: 'failed' })]), false);
  assert.equal(hasLiveRequest([]), false);
  assert.match(SERVICE, /a partial unique index allows one live request per booking/);
});

test('a duplicate POST is a success that created nothing, and is reported as such', () => {
  // `create()` returns the EXISTING row for a seen idempotency key or a unique violation. The only
  // way to tell is whether the id was already on screen.
  assert.equal(wasExisting(['r1', 'r2'], 'r1'), true);
  assert.equal(wasExisting(['r1', 'r2'], 'r3'), false);
  assert.equal(wasExisting([], 'r1'), false);
  assert.match(SERVICE, /if \(seen\) return seen;/);
  assert.match(SERVICE, /Both mean the same thing to the caller: the ask is already in\./);
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /wasExisting\(known, made\.id\)/);
  assert.match(view, /There was already a request for .* Nothing new was raised\./);
});

test('the ids are captured before the request, not after', () => {
  // After the call the screen would be comparing the new request against itself.
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  const confirm = view.slice(view.indexOf('onConfirm={async () => {'), view.indexOf('successMessage='));
  assert.ok(confirm.indexOf('const known =') < confirm.indexOf('await api.post'), 'ids must be read before the POST');
});

test('a second submit cannot be fired while one is in flight', () => {
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  // ActionDialog runs the call through useBusy and disables its own confirm button.
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /const \[busy, run\] = useBusy\(\);/);
  assert.match(dialog, /busy=\{busy\}/);
  // ...and the key is minted ONCE, when the dialog opens, so every retry of that submission
  // carries the same key and the server returns the request it already made. Minting it at submit
  // time instead would give each retry a fresh key — which is exactly a duplicate.
  assert.match(view, /onClick=\{\(\) => setAsking\(\{ key: newKey\(\) \}\)\}/);
  assert.equal(view.match(/newKey\(\)/g)?.length, 1, 'called exactly once — when the dialog opens, never at submit');
  assert.equal(view.match(/toAskBody\(form, asking\.key\)/g)?.length, 2, 'the stored key, in the body and in the copy');
  assert.doesNotMatch(view, /toAskBody\(form, newKey\(\)\)/);
});

// ---------- confirmation and cancellation ----------

test('nothing is sent until the confirmation is accepted', () => {
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.equal(view.match(/api\.post\b/g)?.length, 1, 'exactly one POST in the file');
  // It lives inside the dialog's onConfirm, which ActionDialog calls only on submit.
  assert.match(view, /onConfirm=\{async \(\) => \{[\s\S]*api\.post<RefundRequest>\(bookingRefundsPath\(bookingId\), toAskBody/);
  assert.match(view, /cancelLabel="Go back"/);
  const dialog = read(join('..', 'components', 'ActionDialog.tsx'));
  assert.match(dialog, /result = await onConfirm\(text\.trim\(\)\);/);
});

test('the confirmation says plainly that no money moves', () => {
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /<b>No money moves\.<\/b>/);
  assert.match(view, /approving needs a fresh 2FA code/);
});

// ---------- financial safety ----------

test('nothing in this feature calls the approve or refund endpoints', () => {
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  // The words appear in the copy — the screen explains what finance does next. What must not exist
  // is a CALL: no request of any verb to an approve, reject or refund path.
  assert.doesNotMatch(view, /api\.(get|post|put|patch|delete)[^\n]*\/(approve|reject)/i);
  assert.doesNotMatch(view, /api\.(get|post|put|patch|delete)[^\n]*\/refund['"`\s)]/i, 'the direct-refund route must not be called from here');
  assert.doesNotMatch(view, /useApiQuery[^\n]*\/(approve|reject|refund)['"`]/i);
  // The only path it builds at all is the booking-scoped one.
  assert.equal(view.match(/bookingRefundsPath\(/g)?.length, 2, 'the query and the POST — and nothing else');
  // And the route this does call carries no @StepUp, because it moves nothing.
  const span = CONTROLLER.slice(CONTROLLER.indexOf("@Post('bookings/:bookingId')") - 200, CONTROLLER.indexOf("@Post('bookings/:bookingId')"));
  assert.doesNotMatch(span, /@StepUp\(\)/);
  // Whereas approve does.
  assert.match(CONTROLLER, /@AdminRoles\('finance'\)\n  @StepUp\(\)\n  @Post\(':id\/approve'\)/);
});

test('requested, approved and actually refunded are three different things on screen', () => {
  // `refundedPaise` is money that has gone back. An approved-but-unprocessed request is not in it.
  assert.deepEqual([...REFUND_REQUEST_STATUSES], ['pending', 'approved', 'rejected', 'processed', 'failed']);
  assert.equal(REFUND_REQUEST_STATUS.approved.label, 'Approving');
  assert.equal(REFUND_REQUEST_STATUS.processed.label, 'Refunded');
  assert.notEqual(REFUND_REQUEST_STATUS.approved.label, REFUND_REQUEST_STATUS.processed.label);
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /an approved request that has not been processed yet is not in it/);
});

// ---------- permission gating ----------

test('the section is support and finance only, matching the controller’s class guard', () => {
  const guard = /@AdminRoles\(([^)]*)\)\s*@Controller\('v1\/admin\/refund-requests'\)/.exec(CONTROLLER);
  assert.ok(guard, 'the class guard moved');
  assert.deepEqual([...guard[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), ['finance', 'support']);
  assert.equal(canView('support', 'refundRequests'), true);
  assert.equal(canView('finance', 'refundRequests'), true);
  assert.equal(canView('super', 'refundRequests'), true);
  assert.equal(canView('verifier', 'refundRequests'), false);
  // Neither booking-scoped route overrides the class guard with something wider.
  for (const route of ["@Get('bookings/:bookingId')", "@Post('bookings/:bookingId')"]) {
    const at = CONTROLLER.indexOf(route);
    assert.doesNotMatch(CONTROLLER.slice(CONTROLLER.lastIndexOf('}', at), at), /@AdminRoles/);
  }
});

test('a role that cannot see refund requests never renders or requests the section', () => {
  const detail = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingDetailView.tsx'));
  assert.match(detail, /\{canView\(role, 'refundRequests'\) \? <BookingRefundRequests bookingId=\{b\.id\} role=\{role\} \/> : null\}/);
});

// ---------- loading, error and retry wiring (source-level, not rendered) ----------

test('loading and error states are delegated to the shared QueryView', () => {
  const view = read(join('..', 'app', '(panel)', 'bookings', '[id]', 'BookingRefundRequests.tsx'));
  assert.match(view, /<QueryView\b/);
  assert.match(view, /skeleton=\{<TableSkeleton cols=\{REQUEST_COLS\}/);
  const ui = read(join('..', 'components', 'ui.tsx'));
  assert.match(ui, /if \(state\.error\) return <ErrorState error=\{state\.error\} onRetry=\{state\.reload\}/);
  // A successful ask reloads this section's own query, not the whole page.
  assert.match(view, /onDone=\{\(\) => \{[\s\S]*state\.reload\(\);/);
});

// ---------- regression: the global queue ----------

test('the global refund-request queue is untouched', () => {
  const queue = read(join('..', 'app', '(panel)', 'refund-requests', 'RefundRequestsView.tsx'));
  assert.match(queue, /useApiQuery<RefundRequestPage>\('\/v1\/admin\/refund-requests'/);
  assert.match(queue, /api\.post\(`\/v1\/admin\/refund-requests\/\$\{deciding\.request\.id\}\/\$\{deciding\.action\}`/);
  // The helpers it relies on still behave exactly as before.
  assert.equal(isPending(req({ status: 'pending' })), true);
  assert.equal(isPending(req({ status: 'approved' })), false);
  assert.equal(refundableFor(req({ capturedPaise: 500_000, alreadyRefundedPaise: 50_000 })), 450_000);
  assert.equal(refundableFor(req()), null, 'the queue shows nothing when the columns are absent');
  assert.equal(isOverdrawn(req({ amountPaise: 500_000, capturedPaise: 500_000, alreadyRefundedPaise: 100_000 })), true);
  assert.equal(isOverdrawn(req({ amountPaise: 100_000, capturedPaise: 500_000, alreadyRefundedPaise: 100_000 })), false);
});

// ---------- regression: earlier Admin features ----------

test('ADM-07, ADM-32 and ADM-36 behaviour is unchanged by this work', () => {
  assert.equal(canSeeActivity('super'), true);
  assert.equal(canSeeActivity('finance'), false);
  assert.deepEqual(subjectsQuery({ minScore: '101' }), {});
  assert.deepEqual(coverageBody([]), { categoryIds: [] });
  assert.equal(ratingText('0.0', 0), '—');
});
