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
// ------------------------------------------- ADM-29b: opening a case from the booking it is about
//
// `POST /v1/admin/dispute-cases/bookings/:bookingId` (disputes.controller.ts:97-101) had no caller:
// a case could only ever start in the Customer or Partner app. The controller's own words for this
// route are *"Opening one on somebody's behalf — a phone call that turns into a case."*
//
// It is the controller's class guard, `@AdminRoles('support', 'finance')`, with no `@StepUp`.

export const openDisputePath = (bookingId: string) => `/v1/admin/dispute-cases/bookings/${bookingId}`;

/**
 * Live cases already on a booking, via the queue's own `bookingId` filter.
 *
 * `ListQuery` has always accepted `bookingId` and `live`; only the screen never passed them.
 */
export const bookingDisputesQuery = (bookingId: string) => ({ bookingId, live: true });

/** `OpenDisputeDto`, exactly. */
export const OPEN_SUBJECT = { min: 3, max: 200 } as const;
export const OPEN_DETAILS = { min: 3, max: 4000 } as const;
export const OPEN_MIN_PAISE = 1;
export const OPEN_MAX_PAISE = 100_000_000;

export interface OpenDisputeForm {
  /** Empty until chosen: the DTO has no default and neither should the screen. */
  kind: DisputeKind | '';
  subject: string;
  details: string;
  /** Rupees as typed; optional on the DTO. */
  amount: string;
}

export const EMPTY_OPEN: OpenDisputeForm = { kind: '', subject: '', details: '', amount: '' };

export const isDisputeKind = (v: unknown): v is DisputeKind => DISPUTE_KINDS.includes(v as DisputeKind);

/**
 * What the server would refuse, said first.
 *
 * The amount is **optional**: a service dispute often has no figure attached, and forcing one would
 * invent a number for the case file. When it is given it must be a whole rupee amount inside the
 * DTO's range.
 */
export function openDisputeErrors(form: OpenDisputeForm, toPaise: (s: string) => number | null): Partial<Record<'kind' | 'subject' | 'details' | 'amount', string>> {
  const e: Partial<Record<'kind' | 'subject' | 'details' | 'amount', string>> = {};
  if (!isDisputeKind(form.kind)) e.kind = 'Choose what this is about.';
  const subject = form.subject.trim().length;
  if (subject < OPEN_SUBJECT.min || subject > OPEN_SUBJECT.max) e.subject = `A subject of ${OPEN_SUBJECT.min}–${OPEN_SUBJECT.max} characters.`;
  const details = form.details.trim().length;
  if (details < OPEN_DETAILS.min || details > OPEN_DETAILS.max) e.details = `Say what happened, in ${OPEN_DETAILS.min}–${OPEN_DETAILS.max} characters.`;
  if (form.amount.trim() !== '') {
    const paise = toPaise(form.amount);
    // Two different problems deserve two different sentences. Note that `null` must be tested
    // explicitly: `null < 1` coerces to `0 < 1` and is TRUE, so an unparseable amount would
    // otherwise fall into the range branch and be reported as a number that is out of range.
    if (paise === null) e.amount = 'Enter an amount in rupees, e.g. 500 or 499.50.';
    else if (paise < OPEN_MIN_PAISE || paise > OPEN_MAX_PAISE) e.amount = 'That is outside the range this form can record.';
  }
  return e;
}

/**
 * The body — the DTO's required three, plus the amount only when one was typed.
 *
 * **`chargeId` and `damageReportId` are never sent.** Both are optional on the DTO, and the server
 * checks each belongs to this booking (`CHARGE_NOT_FOUND` / `REPORT_NOT_FOUND`, both 400). The
 * booking detail payload carries neither a charge list nor a damage-report list, so this screen has
 * nothing real to offer and a guessed uuid would simply be refused.
 */
export function toOpenBody(form: OpenDisputeForm, toPaise: (s: string) => number | null): {
  kind: DisputeKind;
  subject: string;
  details: string;
  amountPaise?: number;
} {
  const paise = form.amount.trim() === '' ? null : toPaise(form.amount);
  return {
    kind: form.kind as DisputeKind,
    subject: form.subject.trim(),
    details: form.details.trim(),
    ...(paise !== null && paise >= OPEN_MIN_PAISE ? { amountPaise: paise } : {}),
  };
}

/**
 * Cases on this booking that are still being argued about.
 *
 * **The server will NOT refuse a second one.** `DISPUTE_EXISTS` comes from two partial unique
 * indexes — `disputes_one_live_per_charge` and `disputes_one_live_per_report` — which key on
 * `charge_id` and `damage_report_id`. A booking-level case sends neither, so both are NULL and the
 * indexes do not apply. There is no uniqueness on `booking_id` at all.
 *
 * So this exists to WARN, never to block: telling an admin a case is already open is honest, and
 * refusing to let them open another would be a rule the API does not have.
 */
export function liveCasesOn(data: unknown): DisputeCase[] {
  const items = (data as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items.filter((d): d is DisputeCase => typeof d === 'object' && d !== null && isLive((d as DisputeCase).status));
}

// ------------------------------------------------- ADM-30c: written evidence on a dispute
//
// `POST /v1/admin/dispute-cases/:id/evidence` (disputes.controller.ts:114-118) had no caller. The
// team could ASK a party for evidence (`request-evidence`, already wired) but could not put any on
// the record itself — a photograph emailed to support, or what a caller described on the phone.
//
// **EVIDENCE IS NOT A NOTE, AND THE DIFFERENCE IS IN THE SCHEMA.** `addEvidence` writes to
// `dispute_evidence`; `note` writes to `dispute_events`. In `get()` the events are filtered for a
// non-admin viewer — `WHERE dispute_id = $1 ${isAdmin ? '' : 'AND NOT internal'}` — while the
// evidence query carries **no viewer filter at all**. So an internal note is the team's alone and
// a piece of evidence is part of the record the customer and the vendor both read. That is why
// this is a separate control with its own warning, and why it does not reuse `/note`.
//
// **TEXT-ONLY IS SUPPORTED AND IS ALL THIS SCREEN OFFERS.** The DTO's two fields are both
// optional and the service refuses only when BOTH are missing: "Add a photo or write something."
// Photos are not offered because an admin has no way to upload one — the only `uploads/sign` an
// admin can reach is inspiration's (super-only, inspiration-scoped), and the vendor signer under
// `v1/partner` signs into the vendor's own folder.

export const disputeEvidencePath = (id: string) => `/v1/admin/dispute-cases/${id}/evidence`;

/** `@MaxLength(4000)` on `EvidenceDto.note`. */
export const EVIDENCE_NOTE_MAX = 4000;

/**
 * What is wrong with a written statement, or null.
 *
 * **There is no minimum length on the DTO** — `note` carries `@IsOptional() @IsString()
 * @MaxLength(4000)` and nothing else — so the floor is the service's own: non-empty once trimmed.
 * The risk note next door requires three characters; copying that number here would refuse
 * something the server accepts.
 */
export function evidenceError(note: string): string | null {
  const text = note.trim();
  if (text === '') return 'Write what the evidence is. A statement cannot be empty.';
  if (text.length > EVIDENCE_NOTE_MAX) return `${EVIDENCE_NOTE_MAX} characters at most; this is ${text.length}.`;
  return null;
}

/**
 * The body: a note and nothing else.
 *
 * `photoIds` is never sent — not as an empty array either, which would leave the service's
 * `photos.length` at zero and change nothing, but would claim this screen deals in photographs.
 */
export function toEvidenceBody(note: string): { note: string } {
  return { note: note.trim() };
}

/**
 * Evidence can only be added while the argument is still live.
 *
 * `addEvidence` checks `LIVE.includes(d.status)` and otherwise throws `DISPUTE_CLOSED` (409) —
 * "This dispute has been decided; nothing more can be added." Unlike the assign route, this one
 * really is enforced by the server, so the screen and the API agree rather than the screen
 * deciding on its own.
 */
export const canAddEvidence = (status: DisputeStatus): boolean => isLive(status);

export const DISPUTE_ERRORS: Record<string, string> = {
  DISPUTE_BAD_STATUS: 'Somebody has already moved this one. Reload the page.',
  DISPUTE_CLOSED: 'This dispute has been decided; nothing more can be added.',
  DISPUTE_EXISTS: 'There is already an open dispute about this.',
};
