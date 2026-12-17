// Phase G, Module 4 — refund requests in the panel: shapes, labels and the one rule the form has
// to enforce before the API does.
import type { StatusLabel } from './labels.ts';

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

/** The server's refusals, in words an admin can act on. */
export const REFUND_REQUEST_ERRORS: Record<string, string> = {
  REFUND_TOO_HIGH: 'More has been refunded since this was asked for. Reject it and raise a new one.',
  REFUND_REQUEST_DECIDED: 'Somebody has already decided this one.',
  NOTHING_TO_REFUND: 'No payment was ever captured for this booking.',
  PAYOUT_ALREADY_PAID: 'The vendor has already been paid, so nothing can come off their payout.',
  DEDUCTION_TOO_HIGH: 'More than the vendor’s payout cannot be taken from it.',
};
