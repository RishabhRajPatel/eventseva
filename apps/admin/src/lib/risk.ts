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

// ----------------------------------------------------------- ADM-32b: a note on a risk case
//
// `POST /v1/admin/risk/cases/:id/note` (risk.controller.ts:89-93) had no caller. The dispute case
// file has had notes since Phase G; the risk case file never did, so what somebody found while
// reading a case lived in their head.
//
// **IT IS INTERNAL BY CONSTRUCTION, NOT BY A FLAG.** The dispute note route takes an `internal`
// boolean because a dispute has two other parties who might read it. A risk case has none: the
// whole module is `v1/admin/risk`, `risk_case_events` appears in no other service, and there is no
// customer or partner controller anywhere that reads one. So the screen can say plainly that only
// the team will ever see it — without a checkbox, because there is nothing to choose between.
//
// **A CLOSED CASE STILL ACCEPTS A NOTE.** `note()` checks only that the case exists
// (`SELECT id FROM risk_cases WHERE id = $1` -> `NOT_FOUND`); unlike `assign()` it has no
// `closed_at IS NULL` condition. Recording what was found after a case was cleared is therefore
// allowed, and the screen does not pretend otherwise.

export const riskNotePath = (id: string) => `/v1/admin/risk/cases/${id}/note`;

/** `@IsString() @Length(3, 4000)` — required, unlike the dispute evidence note next door. */
export const RISK_NOTE = { min: 3, max: 4000 } as const;

/** What is wrong with a note, or null. The bounds are the DTO's, counted after trimming. */
export function riskNoteError(note: string): string | null {
  const text = note.trim();
  if (text.length < RISK_NOTE.min) return `Write at least ${RISK_NOTE.min} characters.`;
  if (text.length > RISK_NOTE.max) return `${RISK_NOTE.max} characters at most; this is ${text.length}.`;
  return null;
}

/** The body, whole: `NoteDto` has exactly one field. */
export function toRiskNoteBody(note: string): { note: string } {
  return { note: note.trim() };
}

export const RISK_ERRORS: Record<string, string> = {
  RISK_CASE_STATE: 'This case has already been closed. Open the history to see what was decided.',
  NOT_FOUND: 'This case no longer exists.',
};

// ---------------------------------------------------------------- ADM-32: the subjects list
//
// `GET /v1/admin/risk/subjects` (risk.controller.ts:62-65, risk.service.ts:210-242) groups live
// signals by subject and returns the total, highest first. `RiskSubject` and `RiskSubjectPage`
// above have described it since Phase H; nothing ever called it.
//
// THE ONE RULE THIS WHOLE SECTION OBEYS: **every judgement on this screen is the server's.** The
// band comes back on the row (`bandFor` runs in `risk.service.ts:237`), the review threshold comes
// back on the page (`reviewAt`), and the order comes back in the array. None of the three is
// recomputed here. A panel that derives its own band from a score is a second opinion that will
// eventually disagree with the one the case was opened on, and the reader has no way to tell which
// they are looking at.

export const SUBJECTS_PATH = '/v1/admin/risk/subjects';

/** `PAGE` in risk.service.ts:30. The pager needs it to know whether a short page is the last one. */
export const SUBJECTS_PAGE_SIZE = 25;

/** `@Min(0) @Max(100)` with `@IsInt` on `SubjectsQuery.minScore`. Sending anything else is a 400. */
export const MIN_SCORE_MIN = 0;
export const MIN_SCORE_MAX = 100;

export const isSubjectKind = (v: unknown): v is SubjectKind => v === 'user' || v === 'vendor';

/**
 * What is wrong with a typed minimum score, or null when it is sendable.
 *
 * The bounds are the DTO's, not a preference: a request outside them is refused by the server, and
 * catching it here turns a 400 into a sentence next to the box.
 */
export function minScoreError(raw: string): string | null {
  const text = raw.trim();
  if (text === '') return null;
  if (!/^\d+$/.test(text)) return 'Use a whole number of points.';
  const n = Number(text);
  if (n < MIN_SCORE_MIN || n > MIN_SCORE_MAX) return `Points run from ${MIN_SCORE_MIN} to ${MIN_SCORE_MAX}.`;
  return null;
}

/**
 * The query string, carrying only what the route accepts and only when it is valid.
 *
 * An unreadable minimum is dropped rather than sent: the list then shows everybody, which is the
 * same thing the server does with no filter at all, and the box says what is wrong.
 */
export function subjectsQuery(form: { kind?: string; minScore?: string; page?: number }): Record<string, string | number> {
  const kind = isSubjectKind(form.kind) ? form.kind : undefined;
  const raw = (form.minScore ?? '').trim();
  const minScore = raw !== '' && minScoreError(raw) === null ? Number(raw) : undefined;
  const page = form.page && form.page > 1 ? form.page : undefined;
  return {
    ...(kind ? { kind } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(page ? { page } : {}),
  };
}

/**
 * The rows, **in the order the server sent them**.
 *
 * `ORDER BY score DESC, lastSignalAt DESC, subject_id` — and the service comments on why the last
 * one is there: "without a unique tiebreaker the order of equal scores is undefined, and OFFSET
 * paging then shows one subject twice and another never". Re-sorting here by score alone would put
 * that bug back on the client side of the wire.
 *
 * Rows are normalised, never dropped. `subjectName` is null whenever the LEFT JOIN found nothing —
 * a deleted customer still has live signals, and hiding the row would hide the signals with it.
 */
export function subjectRows(data: unknown): RiskSubject[] {
  const items = (data as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    .map((row) => ({
      subjectKind: isSubjectKind(row.subjectKind) ? row.subjectKind : 'user',
      subjectId: typeof row.subjectId === 'string' ? row.subjectId : '',
      subjectName: typeof row.subjectName === 'string' && row.subjectName.trim() !== '' ? row.subjectName : null,
      score: typeof row.score === 'number' ? row.score : 0,
      // The server's band, never derived from the score here.
      band: row.band === 'low' || row.band === 'medium' || row.band === 'high' ? row.band : 'low',
      signals: typeof row.signals === 'number' ? row.signals : 0,
      rules: Array.isArray(row.rules) ? row.rules.filter((r): r is string => typeof r === 'string') : [],
      lastSignalAt: typeof row.lastSignalAt === 'string' ? row.lastSignalAt : '',
      caseId: typeof row.caseId === 'string' ? row.caseId : null,
      caseStatus: CASE_STATUSES.includes(row.caseStatus as CaseStatus) ? (row.caseStatus as CaseStatus) : null,
    }));
}

/**
 * A rule's name as the catalogue words it.
 *
 * The subjects route returns rule NAMES only (`array_agg(DISTINCT rule)`); the labels live on
 * `GET /v1/admin/risk/rules`, which this page already reads on its "How scoring works" tab. So the
 * label shown is still the server's own — and when the catalogue has not loaded, or the rule is
 * not in it, the raw name is shown rather than a guess at what it might mean.
 */
export function ruleLabel(rule: string, catalogue: RiskRule[] | undefined): string {
  return catalogue?.find((r) => r.rule === rule)?.label ?? rule;
}

/**
 * The subject's own page in the panel, or null when there is not one.
 *
 * Vendors have `/vendors/[id]`. **Customers have no detail page at all** — `(panel)/users` is a
 * list, and its search matches phone or name, never an id (admin-ops.controller.ts:502). So there
 * is nowhere to send a reader for a customer, and inventing `/users?q=<id>` would be a link to an
 * empty result. The signals drilldown below works for both kinds, which is why it is the one every
 * row gets.
 */
export function subjectHref(
  subject: Pick<RiskSubject, 'subjectKind' | 'subjectId'>,
  allowed: { vendors: boolean },
): string | null {
  if (subject.subjectKind !== 'vendor' || !subject.subjectId) return null;
  return allowed.vendors ? `/vendors/${encodeURIComponent(subject.subjectId)}` : null;
}
