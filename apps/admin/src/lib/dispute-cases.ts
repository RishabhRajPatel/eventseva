// Phase G, Module 3 — dispute case files in the panel.
//
// The transition map mirrors `ALLOWED_FROM` in apps/backend/src/disputes/disputes.service.ts. The
// API refuses anything else with a 409, so this only decides which buttons a row shows — an admin
// should not be offered a move that is going to come back as an error.
import type { StatusLabel } from './labels.ts';

export const DISPUTE_STATUSES = ['open', 'under_review', 'resolved', 'rejected', 'escalated'] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

export const DISPUTE_KINDS = ['charge', 'damage', 'service', 'payment', 'other'] as const;
export type DisputeKind = (typeof DISPUTE_KINDS)[number];

export const DISPUTE_DECISIONS = ['customer', 'vendor', 'split', 'no_fault'] as const;
export type DisputeDecision = (typeof DISPUTE_DECISIONS)[number];

export interface DisputeEvent {
  id: number;
  event: string;
  actorRole: 'customer' | 'vendor' | 'admin' | 'system';
  internal: boolean;
  note: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface DisputeEvidence {
  id: string;
  role: 'customer' | 'vendor' | 'admin';
  photoId: string | null;
  note: string | null;
  createdAt: string;
}

export interface DisputeCase {
  id: string;
  bookingId: string;
  kind: DisputeKind;
  chargeId: string | null;
  damageReportId: string | null;
  raisedByRole: 'customer' | 'vendor' | 'admin';
  subject: string;
  details: string;
  amountPaise: number | null;
  status: DisputeStatus;
  assignedTo: string | null;
  assignedToEmail?: string | null;
  decision: DisputeDecision | null;
  decisionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  vendorName?: string;
  customerName?: string;
  day?: string;
  bookingAmountPaise?: number;
  bookingStatus?: string;
  eventTitle?: string;
  evidenceCount?: number;
  /** Only on a single case, not on a list row. */
  events?: DisputeEvent[];
  evidence?: DisputeEvidence[];
}

export interface DisputeCasePage {
  items: DisputeCase[];
  page: number;
  hasMore: boolean;
}

export const DISPUTE_STATUS: Record<DisputeStatus, StatusLabel> = {
  open: { label: 'Open', tone: 'warning' },
  under_review: { label: 'Under review', tone: 'info' },
  escalated: { label: 'Escalated', tone: 'danger' },
  resolved: { label: 'Resolved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'neutral' },
};

export const DISPUTE_KIND_LABELS: Record<DisputeKind, string> = {
  charge: 'A charge',
  damage: 'Damage',
  service: 'The service',
  payment: 'A payment',
  other: 'Something else',
};

/** Which way it went. "Split" is both sides; "no fault" is neither. */
export const DECISION_LABELS: Record<DisputeDecision, string> = {
  customer: 'For the customer',
  vendor: 'For the vendor',
  split: 'Split between them',
  no_fault: 'Nobody at fault',
};

export const RAISED_BY: Record<DisputeCase['raisedByRole'], string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  admin: 'EventSeva',
};

export type DisputeMove = 'review' | 'escalate' | 'resolve' | 'reject' | 'reopen';

const ALLOWED_FROM: Record<DisputeMove, DisputeStatus[]> = {
  review: ['open', 'escalated'],
  escalate: ['open', 'under_review'],
  resolve: ['open', 'under_review', 'escalated'],
  reject: ['open', 'under_review', 'escalated'],
  reopen: ['resolved', 'rejected'],
};

/** The moves a case in this status allows, in the order they should be offered. */
export function movesFor(status: DisputeStatus): DisputeMove[] {
  return (Object.keys(ALLOWED_FROM) as DisputeMove[]).filter((m) => ALLOWED_FROM[m].includes(status));
}

/** Still being argued about — the ones that belong in the queue. */
export const isLive = (status: DisputeStatus) => status === 'open' || status === 'under_review' || status === 'escalated';

export const MOVE_COPY: Record<DisputeMove, { button: string; title: string; confirm: string; busy: string; done: string }> = {
  review: { button: 'Start reviewing', title: 'Start reviewing this dispute?', confirm: 'Start review', busy: 'Starting…', done: 'Under review.' },
  escalate: { button: 'Escalate', title: 'Escalate this dispute?', confirm: 'Escalate', busy: 'Escalating…', done: 'Escalated.' },
  resolve: { button: 'Resolve', title: 'Record the decision', confirm: 'Record decision', busy: 'Saving…', done: 'Decision recorded. Both sides were told.' },
  reject: { button: 'Reject', title: 'Reject this dispute?', confirm: 'Reject dispute', busy: 'Rejecting…', done: 'Dispute rejected. Both sides were told.' },
  reopen: { button: 'Reopen', title: 'Reopen this dispute?', confirm: 'Reopen', busy: 'Reopening…', done: 'Reopened.' },
};

/** Which moves need a reason in the dialog. Starting a review does not. */
export const moveNeedsNote = (m: DisputeMove) => m !== 'review';

/** What each history row says, in words. */
export function eventLabel(e: DisputeEvent): string {
  const map: Record<string, string> = {
    opened: 'Opened',
    assigned: 'Assigned',
    status_changed: 'Status changed',
    note: e.internal ? 'Internal note' : 'Note',
    evidence_requested: 'Asked for evidence',
    evidence_added: 'Evidence added',
    decided: 'Decided',
    escalated: 'Escalated',
    reopened: 'Reopened',
  };
  return map[e.event] ?? e.event;
}

/** The server's refusals, in words an admin can act on. */
export const DISPUTE_ERRORS: Record<string, string> = {
  DISPUTE_BAD_STATUS: 'Somebody has already moved this one. Reload the page.',
  DISPUTE_CLOSED: 'This dispute has been decided; nothing more can be added.',
  DISPUTE_EXISTS: 'There is already an open dispute about this.',
};
