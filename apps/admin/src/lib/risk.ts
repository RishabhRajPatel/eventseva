// Phase H, Module 1 — fraud detection in the panel: the shapes the API returns, and the pure
// functions that turn them into something a person can act on.
//
// The vocabulary here is deliberate and worth keeping. Nothing in this module says "fraud",
// "fraudster" or "guilty"; it says *signal*, *score*, *case* and *look*. A rule-based score built
// on thresholds nobody has yet validated against real fraud is a reason for a person to read a
// file, and a screen that calls it anything stronger will be read as a verdict by somebody in a
// hurry — which is precisely what the rules themselves are written to avoid.
import type { StatusLabel } from './labels.ts';

export type SubjectKind = 'user' | 'vendor';
export type Severity = 'low' | 'medium' | 'high';
export type CaseStatus = 'open' | 'investigating' | 'cleared' | 'action_taken';

export interface RiskRule {
  rule: string;
  label: string;
  subject: SubjectKind;
  severity: Severity;
  score: number;
  windowHours: number;
  fires: string;
}

export interface RiskRules {
  reviewAt: number;
  scoreCap: number;
  lifetimeDays: number;
  rules: RiskRule[];
}

export interface RiskSubject {
  subjectKind: SubjectKind;
  subjectId: string;
  subjectName: string | null;
  score: number;
  band: Severity;
  signals: number;
  rules: string[];
  lastSignalAt: string;
  caseId: string | null;
  caseStatus: CaseStatus | null;
}

export interface RiskSubjectPage {
  items: RiskSubject[];
  page: number;
  hasMore: boolean;
  reviewAt: number;
}

export interface RiskSignal {
  id: number;
  subjectKind: SubjectKind;
  subjectId: string;
  subjectName: string | null;
  rule: string;
  label: string;
  score: number;
  severity: Severity;
  windowFrom: string;
  windowTo: string;
  evidence: Record<string, unknown>;
  createdAt: string;
  caseId: string | null;
  fires?: string | null;
}

export interface RiskSignalPage {
  items: RiskSignal[];
  page: number;
  hasMore: boolean;
}

export interface RiskCase {
  id: string;
  subjectKind: SubjectKind;
  subjectId: string;
  subjectName: string | null;
  score: number;
  band: Severity;
  status: CaseStatus;
  assignedTo: string | null;
  assignedToEmail: string | null;
  openedAt: string;
  closedAt: string | null;
  closedByEmail?: string | null;
  resolution: string | null;
  signals?: number;
}

export interface RiskCasePage {
  items: RiskCase[];
  page: number;
  hasMore: boolean;
}

export interface RiskCaseEvent {
  id: number;
  event: string;
  note: string | null;
  data: Record<string, unknown>;
  createdAt: string;
  adminEmail: string | null;
}

/**
 * The case file. `signals` is the evidence itself here, where the list only carries how many —
 * hence `Omit`: the same word means a count in one response and the rows in the other.
 */
export interface RiskCaseFile extends Omit<RiskCase, 'signals'> {
  subject: Record<string, unknown> | null;
  signals: RiskSignal[];
  events: RiskCaseEvent[];
}

export interface ScanResult {
  to: string;
  signalsFound: number;
  signalsNew: number;
  casesOpened: number;
  byRule: { rule: string; windowHours: number; from: string; subjects: number }[];
}

export const CASE_STATUSES: readonly CaseStatus[] = ['open', 'investigating', 'cleared', 'action_taken'];

export const CASE_STATUS: Record<CaseStatus, StatusLabel> = {
  open: { label: 'Not looked at', tone: 'warning' },
  investigating: { label: 'Being looked at', tone: 'info' },
  cleared: { label: 'Nothing found', tone: 'success' },
  action_taken: { label: 'Acted on', tone: 'dark' },
};

export const BAND: Record<Severity, StatusLabel> = {
  low: { label: 'Low', tone: 'neutral' },
  medium: { label: 'Worth a look', tone: 'warning' },
  high: { label: 'Look first', tone: 'danger' },
};

export const SUBJECT_LABELS: Record<SubjectKind, string> = {
  user: 'Customer',
  vendor: 'Vendor',
};

/** What each move is called, and what it actually does — which is never "block somebody". */
export const MOVE_COPY: Record<'investigate' | 'clear' | 'action-taken', { label: string; title: string; description: string; needsNote: boolean }> = {
  investigate: {
    label: 'Start looking',
    title: 'Start looking into this',
    description: 'Marks the case as yours to work through. Nothing else changes.',
    needsNote: false,
  },
  clear: {
    label: 'Nothing here',
    title: 'Close as nothing',
    description:
      'Records that somebody looked and found nothing. The signals stay on the record so a later pattern is still visible.',
    needsNote: true,
  },
  'action-taken': {
    label: 'Acted on',
    title: 'Close as acted on',
    description:
      'Records that somebody looked and decided to act. It does not carry the action out: blocking a customer and suspending a vendor each happen on their own page, with their own permission and their own 2FA check.',
    needsNote: true,
  },
};

export const MOVES_FOR: Record<CaseStatus, (keyof typeof MOVE_COPY)[]> = {
  open: ['investigate', 'clear', 'action-taken'],
  investigating: ['clear', 'action-taken'],
  cleared: [],
  action_taken: [],
};

export const isLive = (c: { status: CaseStatus }) => c.status === 'open' || c.status === 'investigating';

/**
 * Evidence as a readable line.
 *
 * The keys are camelCase counts from the detector (`failedPayments`, `unitsMoved`); a reviewer
 * should not have to read JSON to find out what fired. Money arrives in paise and is the one thing
 * that must not be printed raw — "1500000" and "₹15,000" are a factor-of-a-hundred apart.
 */
export function evidenceLines(evidence: Record<string, unknown>, rupees: (paise: number) => string): string[] {
  return Object.entries(evidence).map(([key, value]) => {
    const label = key
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (c) => c.toUpperCase())
      .replace(/ Paise$/, '');
    if (key.endsWith('Paise') && typeof value === 'number') return `${label}: ${rupees(value)}`;
    if (Array.isArray(value)) return `${label}: ${value.join(', ')}`;
    return `${label}: ${String(value)}`;
  });
}

export const DURATION = (hours: number) =>
  hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? '' : 's'}` : `${hours} hour${hours === 1 ? '' : 's'}`;

export const RISK_ERRORS: Record<string, string> = {
  RISK_CASE_STATE: 'This case has already been closed. Open the history to see what was decided.',
  NOT_FOUND: 'This case no longer exists.',
};
