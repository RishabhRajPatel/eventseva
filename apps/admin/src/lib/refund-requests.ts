// Phase G, Module 4 — refund requests in the panel: shapes, labels and the one rule the form has
// to enforce before the API does.
import type { StatusLabel } from './labels.ts';
import { rupeesToPaise } from './money.ts';

export const REFUND_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'processed', 'failed'] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

export interface RefundRequest {
  id: string;
  bookingId: string;
  disputeId: string | null;
  requestedByRole: 'customer' | 'vendor' | 'admin';
  reason: string;
  amountPaise: number;
  fromVendorPayout: boolean;
  status: RefundRequestStatus;
  decidedAt: string | null;
  decisionNote: string | null;
  decidedByEmail?: string | null;
  refundId: string | null;
  processedAt: string | null;
  lastError: string | null;
  createdAt: string;
  vendorName?: string;
  customerName?: string;
  day?: string;
  bookingAmountPaise?: number;
  bookingStatus?: string;
  /** What the gateway actually took, and what has already gone back. */
  capturedPaise?: number;
  alreadyRefundedPaise?: number;
}

export interface RefundRequestPage {
  items: RefundRequest[];
  page: number;
  hasMore: boolean;
}

export const REFUND_REQUEST_STATUS: Record<RefundRequestStatus, StatusLabel> = {
  pending: { label: 'Waiting', tone: 'warning' },
  approved: { label: 'Approving', tone: 'info' },
  processed: { label: 'Refunded', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
};

export const ASKED_BY: Record<RefundRequest['requestedByRole'], string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  admin: 'EventSeva',
};

/** Only a request nobody has decided yet can be approved or rejected. */
export const isPending = (r: Pick<RefundRequest, 'status'>) => r.status === 'pending';

/**
 * What is still refundable on the booking behind a request: what was captured, less what has
 * already gone back.
 *
 * The server checks this again inside its own transaction when the request is approved, and that
 * second check is the one that counts — between asking and approving, a cancellation refund may
 * have gone out. This is here so the queue can show an admin that a request has been overtaken
 * before they press Approve and get a refusal.
 */
export function refundableFor(r: RefundRequest): number | null {
  if (r.capturedPaise === undefined || r.alreadyRefundedPaise === undefined) return null;
  return Math.max(0, r.capturedPaise - r.alreadyRefundedPaise);
}

/** True when the amount asked for no longer fits what is left. */
export function isOverdrawn(r: RefundRequest): boolean {
  const left = refundableFor(r);
  return left !== null && isPending(r) && r.amountPaise > left;
}

// ------------------------------------------- ADM-22b: one booking's refund requests and refunds
//
// `GET/POST /v1/admin/refund-requests/bookings/:bookingId` (refund-requests.controller.ts:61-71).
// Both are the controller's class guard, `@AdminRoles('finance', 'support')`, and neither carries
// `@StepUp`. **Neither moves money.** The only route that does is `:id/approve` — finance-only,
// step-up'd — and nothing in this block calls it.
//
// THE THREE NUMBERS ARE THE SERVER'S, AND ARE NEVER RECOMPUTED HERE. `refundable()` returns
// `capturedPaise`, `refundedPaise` and `refundablePaise = max(0, captured - refunded)` from the
// payments table and `bookings.refund_paise`. The panel prints them. `refundableFor` above exists
// for the global queue, where the page has to spot a request overtaken by a later refund; on this
// screen the server has just told us the answer, so asking twice could only invent a disagreement.

export const bookingRefundsPath = (bookingId: string) => `/v1/admin/refund-requests/bookings/${bookingId}`;

/** A row from the `refunds` table, as `forBooking` selects it — fewer columns than the queue's. */
export interface BookingRefund {
  id: string;
  amountPaise: number;
  reason: string;
  status: string;
  createdAt: string;
  processedAt: string | null;
}

/** Exactly what `forBooking` returns: `{ requests, refunds, ...refundable }`. */
export interface BookingRefundHistory {
  requests: RefundRequest[];
  refunds: BookingRefund[];
  capturedPaise: number;
  refundedPaise: number;
  refundablePaise: number;
  bookingStatus: string;
}

/**
 * `AskDto`, and nothing beyond it.
 *
 * **These are not the direct-refund form's rules.** `refundFormErrors` in lib/money enforces ₹1
 * minimum and a 5–300 character reason, because that is what `POST /bookings/:id/refund` takes.
 * `AskDto` is `@IsInt @Min(1) @Max(100_000_000)` paise and `@Length(3, 500)`. Copying the other
 * form's numbers would reject requests the server would have accepted.
 */
export const ASK_REASON = { min: 3, max: 500 } as const;
export const ASK_MIN_PAISE = 1;
export const ASK_MAX_PAISE = 100_000_000;

export interface AskForm {
  amount: string;
  reason: string;
  /** Admin-only on the DTO; the service refuses it from anyone else rather than ignoring it. */
  fromVendorPayout: boolean;
}

export const EMPTY_ASK: AskForm = { amount: '', reason: '', fromVendorPayout: false };

/**
 * What is wrong with the form, or nothing.
 *
 * The ceiling is `refundablePaise` **as the server reported it** — the same check `create()` makes
 * (`REFUND_TOO_HIGH` with `maxPaise` attached). Catching it here turns a 400 into a sentence under
 * the box; the server checks again anyway, and again inside `adminRefund` when finance approves,
 * and that last check is the one that counts.
 */
export function askErrors(form: AskForm, refundablePaise: number): Partial<Record<'amount' | 'reason', string>> {
  const e: Partial<Record<'amount' | 'reason', string>> = {};
  const paise = rupeesToPaise(form.amount);
  if (paise === null) e.amount = 'Enter an amount in rupees, e.g. 500 or 499.50.';
  else if (paise < ASK_MIN_PAISE) e.amount = 'Ask for at least 1 paisa.';
  else if (paise > ASK_MAX_PAISE) e.amount = 'That is more than this form can ask for.';
  else if (paise > refundablePaise) e.amount = `At most ${rupeesText(refundablePaise)} can still be refunded on this booking.`;
  const reason = form.reason.trim().length;
  if (reason < ASK_REASON.min || reason > ASK_REASON.max) {
    e.reason = `Reason must be ${ASK_REASON.min}–${ASK_REASON.max} characters.`;
  }
  return e;
}

/** Money in a sentence, matching how the server words its own refusal. */
const rupeesText = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

/**
 * The body, with every optional field omitted rather than sent empty.
 *
 * `disputeId` is deliberately absent: the DTO accepts one, but the server requires it to belong to
 * this booking, and this screen has no dispute picker to choose a real one from. Sending nothing is
 * valid; sending a guess is a 400.
 */
export function toAskBody(form: AskForm, idempotencyKey: string): {
  amountPaise: number;
  reason: string;
  fromVendorPayout?: boolean;
  idempotencyKey?: string;
} {
  return {
    amountPaise: rupeesToPaise(form.amount) ?? 0,
    reason: form.reason.trim(),
    ...(form.fromVendorPayout ? { fromVendorPayout: true } : {}),
    ...(idempotencyKey.length >= 8 && idempotencyKey.length <= 120 ? { idempotencyKey } : {}),
  };
}

/** The history, read defensively; the server's order is kept (requests newest first). */
export function bookingHistory(data: unknown): BookingRefundHistory {
  const d = (data ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    requests: Array.isArray(d.requests) ? (d.requests.filter((r) => typeof r === 'object' && r !== null) as RefundRequest[]) : [],
    refunds: Array.isArray(d.refunds) ? (d.refunds.filter((r) => typeof r === 'object' && r !== null) as BookingRefund[]) : [],
    capturedPaise: num(d.capturedPaise),
    refundedPaise: num(d.refundedPaise),
    refundablePaise: num(d.refundablePaise),
    bookingStatus: typeof d.bookingStatus === 'string' ? d.bookingStatus : '',
  };
}

/**
 * Whether a booking already has a request nobody has settled.
 *
 * A partial unique index on the table allows exactly one live request per booking, where "live" is
 * `pending` or `approved` — so asking again while one of those is open cannot create a second.
 */
export const hasLiveRequest = (requests: Pick<RefundRequest, 'status'>[]): boolean =>
  requests.some((r) => r.status === 'pending' || r.status === 'approved');

/**
 * Did that POST actually create something?
 *
 * **The response cannot say so on its own.** `create()` returns the EXISTING request — with 201 —
 * when the idempotency key has been seen before, or when the one-live-request index rejects the
 * insert. Both are successes that made nothing. Comparing the returned id against the ids the
 * screen already had is the only honest way to tell, and it is the difference between telling an
 * admin "raised" and telling them "there was already one".
 */
export const wasExisting = (knownIds: readonly string[], returnedId: string): boolean =>
  knownIds.includes(returnedId);

/** The server's refusals, in words an admin can act on. */
export const REFUND_REQUEST_ERRORS: Record<string, string> = {
  REFUND_TOO_HIGH: 'More has been refunded since this was asked for. Reject it and raise a new one.',
  REFUND_REQUEST_DECIDED: 'Somebody has already decided this one.',
  NOTHING_TO_REFUND: 'No payment was ever captured for this booking.',
  PAYOUT_ALREADY_PAID: 'The vendor has already been paid, so nothing can come off their payout.',
  DEDUCTION_TOO_HIGH: 'More than the vendor’s payout cannot be taken from it.',
};
