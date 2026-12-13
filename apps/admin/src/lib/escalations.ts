// Phase E — the escalation queue in the panel: damage and missing-item reports the vendor and the
// customer could not settle between them.
//
// The routes have existed since Phase E and the panel had no screen for them, which the phase
// report called the largest single gap in the product: an escalated report was reachable by API
// only, so in practice nobody read one. (It was worse than that — `AdminDamageController` stacked
// `AuthGuard` in front of `AdminGuard`, so every admin token was refused with a 401 before the
// role guard ran. Fixed with this screen.)
import type { StatusLabel } from './labels.ts';

export const REPORT_STATUSES = ['open', 'under_review', 'agreed', 'disputed', 'escalated', 'resolved', 'withdrawn'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const RESPONSIBLE_PARTIES = ['undetermined', 'customer', 'vendor', 'driver', 'shared', 'no_fault'] as const;
export type ResponsibleParty = (typeof RESPONSIBLE_PARTIES)[number];

export const REPAIR_STATUSES = ['not_required', 'requested', 'in_progress', 'repaired', 'written_off'] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

/** One photo or written statement on a report. Append-only: the database refuses to change one. */
export interface Evidence {
  id: string;
  role: 'before' | 'after' | 'support';
  photoId: string | null;
  note: string | null;
  uploadedRole: 'vendor' | 'customer' | 'admin';
  createdAt: string;
}

export interface ReportEvent {
  id: number;
  event: string;
  actorRole: 'vendor' | 'customer' | 'admin' | 'system';
  actorName: string | null;
  note: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

export interface DamageReport {
  id: string;
  bookingId: string;
  lineId: string;
  itemId: string | null;
  kind: 'damage' | 'missing';
  qty: number;
  category: string;
  description: string;
  conditionBefore: string | null;
  conditionAfter: string | null;
  estimatedCostPaise: number;
  actualCostPaise: number;
  expectedQty: number | null;
  returnedQty: number | null;
  responsibleParty: ResponsibleParty;
  resolution: string | null;
  repairStatus: RepairStatus;
  repairedAt: string | null;
  status: ReportStatus;
  chargeId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  itemName: string | null;
  unit: string | null;
  dispatchedQty: number | null;
  countedDamaged: number | null;
  countedMissing: number | null;
  dispatchCondition: string | null;
  dispatchNote: string | null;
  customerName?: string | null;
  vendorName?: string | null;
}

/** The detail call adds the two append-only lists; the queue does not carry them. */
export interface DamageReportDetail extends DamageReport {
  evidence: Evidence[];
  history: ReportEvent[];
}

export interface ReportPage {
  items: DamageReport[];
  hasMore: boolean;
  total: number;
}

export const REPORT_STATUS: Record<ReportStatus, StatusLabel> = {
  open: { label: 'Open', tone: 'warning' },
  under_review: { label: 'Being read', tone: 'info' },
  agreed: { label: 'Agreed', tone: 'success' },
  disputed: { label: 'Disputed', tone: 'danger' },
  escalated: { label: 'Waiting on us', tone: 'danger' },
  resolved: { label: 'Decided', tone: 'success' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

export const RESPONSIBLE_LABELS: Record<ResponsibleParty, string> = {
  undetermined: 'Nobody yet',
  customer: 'The customer',
  vendor: 'The vendor',
  driver: 'The driver',
  shared: 'Both, shared',
  no_fault: 'Nobody at fault',
};

/**
 * What choosing each answer actually does, in the words an admin needs before they choose.
 *
 * Only `customer` and `shared` leave the charge standing. Everything else waives it — the service
 * does that, not this screen, but an admin pressing the button should know it before they press.
 */
export const RESPONSIBLE_EFFECT: Record<ResponsibleParty, string> = {
  undetermined: 'Cannot be used to decide — a decision has to name somebody.',
  customer: 'The charge raised against the customer stands.',
  vendor: 'The charge is waived. The vendor carries the cost.',
  driver: 'The charge is waived. It is a delivery matter, not the customer’s.',
  shared: 'The charge stands; split it by changing the amount before deciding.',
  no_fault: 'The charge is waived. Nobody is answerable.',
};

export const REPAIR_LABELS: Record<RepairStatus, string> = {
  not_required: 'No repair needed',
  requested: 'Repair asked for',
  in_progress: 'Being repaired',
  repaired: 'Repaired, back in the yard',
  written_off: 'Written off',
};

export const CONDITION_LABELS: Record<string, string> = {
  new: 'New',
  good: 'Good',
  used: 'Used',
  needs_repair: 'Needs repair',
};

export const EVIDENCE_ROLE: Record<Evidence['role'], string> = {
  before: 'Before (at dispatch)',
  after: 'After (on return)',
  support: 'Supporting',
};

export const BY_ROLE: Record<Evidence['uploadedRole'], string> = {
  vendor: 'Vendor',
  customer: 'Customer',
  admin: 'EventSeva',
};

export const EVENT_LABELS: Record<string, string> = {
  opened: 'Report opened',
  comment: 'Comment',
  evidence_added: 'Evidence added',
  status_changed: 'Status changed',
  cost_changed: 'Cost or charge changed',
  repair_changed: 'Repair changed',
  responsibility_set: 'Responsibility named',
  escalated: 'Escalated to EventSeva',
  resolved: 'Decided',
  withdrawn: 'Withdrawn',
};

/** A report still being argued about. Decided and withdrawn ones take no more comments. */
export const isLive = (s: ReportStatus) => s !== 'resolved' && s !== 'withdrawn';

/** What the queue holds: asked for by somebody, not yet decided by anybody. */
export const isWaitingOnUs = (s: ReportStatus) => s === 'escalated' || s === 'under_review';

/** Only an escalated report can be taken up, and only once. */
export const canTakeUp = (s: ReportStatus) => s === 'escalated';

/** A decision has to name somebody; `undetermined` is the absence of one. */
export const isDecidable = (p: ResponsibleParty) => p !== 'undetermined';

/**
 * How much the return actually counted for this line, by the kind the report is about.
 *
 * Shown next to the report's own quantity because the one thing a report may never do is describe
 * more than the return counted — three broken chairs can carry one report for three or three for
 * one, never four. An admin reading an escalation should be able to see that ceiling without
 * opening the booking.
 */
export function countedFor(r: Pick<DamageReport, 'kind' | 'countedDamaged' | 'countedMissing'>): number | null {
  const n = r.kind === 'damage' ? r.countedDamaged : r.countedMissing;
  return n ?? null;
}

/** The server's refusals, in words an admin can act on. */
export const ESCALATION_ERRORS: Record<string, string> = {
  REPORT_NOT_ESCALATED: 'Nobody has escalated this one — the two of them are still settling it.',
  REPORT_CLOSED: 'This report has already been decided or withdrawn.',
  REPORT_NOT_FOUND: 'That report no longer exists.',
  ALREADY_CHARGED: 'The counted return already charged this item and the customer has answered it.',
};
