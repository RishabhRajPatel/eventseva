// Phase G, Module 2 — commission rates in the panel: the shapes the API returns, and the form
// rules, kept here as pure functions so they can be tested without a browser.
//
// The rules below mirror `CreateCommissionRuleDto` and `CommissionService` on the server. The
// server still decides — this only stops the admin from sending something it is going to refuse,
// and explains why before they press the button.
import { rupeesToPaise } from './money.ts';

export type CommissionScope = 'platform' | 'category' | 'vendor';
export type CommissionKind = 'percent' | 'fixed';

export interface CommissionRule {
  id: string;
  scope: CommissionScope;
  categoryId: number | null;
  categoryName: string | null;
  vendorId: string | null;
  vendorName: string | null;
  kind: CommissionKind;
  percent: number | null;
  fixedPaise: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  createdByEmail?: string | null;
  createdAt: string;
  live?: boolean;
  bookingsCharged?: number;
}

export interface CommissionRules {
  items: CommissionRule[];
}

export interface EffectiveRate {
  vendorId: string;
  vendorName: string;
  at: string;
  ruleId: string | null;
  scope: CommissionScope;
  kind: CommissionKind;
  percent: number;
  fixedPaise: number;
}

export const SCOPE_LABELS: Record<CommissionScope, string> = {
  platform: 'Everyone',
  category: 'One category',
  vendor: 'One vendor',
};

/** "12%" or "₹500 a booking". `fmt` formats paise (rupees() in the app). */
export function rateSummary(r: Pick<CommissionRule, 'kind' | 'percent' | 'fixedPaise'>, fmt: (paise: number) => string): string {
  return r.kind === 'fixed' ? `${fmt(r.fixedPaise ?? 0)} a booking` : `${r.percent ?? 0}%`;
}

/** What a rule applies to, in words: "Everyone", "DJ", "Raj DJ". */
export function rateTarget(r: CommissionRule): string {
  if (r.scope === 'category') return r.categoryName ?? 'A category';
  if (r.scope === 'vendor') return r.vendorName ?? 'A vendor';
  return SCOPE_LABELS.platform;
}

/**
 * Whether a rule is in force at a given instant. The server answers the same question with the same
 * arithmetic; this is for the list, which has to colour a row without asking again.
 */
export function isLive(r: Pick<CommissionRule, 'effectiveFrom' | 'effectiveTo'>, now = Date.now()): boolean {
  return new Date(r.effectiveFrom).getTime() <= now && (r.effectiveTo === null || new Date(r.effectiveTo).getTime() > now);
}

export interface CommissionForm {
  scope: CommissionScope;
  /** '' until one is picked. */
  categoryId: string;
  vendorId: string;
  kind: CommissionKind;
  /** Percent (0–100) for a percent rate, rupees for a flat one. */
  value: string;
  /** 'YYYY-MM-DDTHH:mm' from a datetime-local input; empty means "now". */
  effectiveFrom: string;
  note: string;
}

export const EMPTY_FORM: CommissionForm = {
  scope: 'platform', categoryId: '', vendorId: '', kind: 'percent', value: '', effectiveFrom: '', note: '',
};

export type CommissionField = 'target' | 'value' | 'effectiveFrom';

/**
 * What is wrong with the form, as a field → message map.
 *
 * `advancePercent` comes from platform settings: commission is taken out of the advance, so a rate
 * above it would make a payout a negative number. The server refuses that too — saying it here just
 * means the admin finds out while typing rather than after sending.
 */
export function formErrors(f: CommissionForm, advancePercent: number): Partial<Record<CommissionField, string>> {
  const errors: Partial<Record<CommissionField, string>> = {};

  if (f.scope === 'category' && !f.categoryId) errors.target = 'Choose a category.';
  if (f.scope === 'vendor' && !f.vendorId) errors.target = 'Choose a vendor.';

  const raw = f.value.trim();
  if (!raw) {
    errors.value = f.kind === 'percent' ? 'Enter a percentage.' : 'Enter an amount.';
  } else if (f.kind === 'percent') {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) errors.value = 'Enter a percentage.';
    else if (n > 100) errors.value = 'A percentage cannot be more than 100.';
    else if (Math.round(n * 100) !== n * 100) errors.value = 'At most two decimal places.';
    else if (n > advancePercent) errors.value = `Cannot be more than the ${advancePercent}% advance, or the payout would be negative.`;
  } else if (rupeesToPaise(raw) === null) {
    errors.value = 'Enter an amount in rupees.';
  }

  if (f.effectiveFrom) {
    const at = new Date(f.effectiveFrom).getTime();
    if (Number.isNaN(at)) errors.effectiveFrom = 'That is not a real date.';
    // A minute of slack, the same as the server's: "now" typed and sent seconds later is not the past.
    else if (at < Date.now() - 60_000) errors.effectiveFrom = 'A rate can only start now or in the future.';
  }
  return errors;
}

/** The form as the API wants it. Only call this when `formErrors` is empty. */
export function toCreateBody(f: CommissionForm): Record<string, unknown> {
  return {
    scope: f.scope,
    ...(f.scope === 'category' ? { categoryId: Number(f.categoryId) } : {}),
    ...(f.scope === 'vendor' ? { vendorId: f.vendorId } : {}),
    kind: f.kind,
    ...(f.kind === 'percent' ? { percent: Number(f.value.trim()) } : { fixedPaise: rupeesToPaise(f.value.trim()) }),
    ...(f.effectiveFrom ? { effectiveFrom: new Date(f.effectiveFrom).toISOString() } : {}),
    ...(f.note.trim() ? { note: f.note.trim() } : {}),
  };
}

// ---------- ADM-28: what one vendor is actually charged ----------

/**
 * `GET /v1/admin/commission/effective` takes a vendor and, optionally, a moment.
 *
 * `at` IN THE PAST IS THE POINT OF THIS SCREEN, not a mistake to guard against: the question it
 * answers is "why was this booking charged 12% on 3 March", and the server resolves the rules that
 * covered that instant. That is the opposite of publishing, where a past start is refused — so the
 * backdating check deliberately does NOT appear here.
 */
export function effectiveQuery(vendorId: string, at: string): Record<string, string> {
  return { vendorId, ...(at.trim() ? { at: new Date(at).toISOString() } : {}) };
}

export type EffectiveField = 'vendorId' | 'at';

export function effectiveErrors(vendorId: string, at: string): Partial<Record<EffectiveField, string>> {
  const errors: Partial<Record<EffectiveField, string>> = {};
  if (!vendorId) errors.vendorId = 'Choose a vendor.';
  if (at.trim() && Number.isNaN(new Date(at).getTime())) errors.at = 'That is not a real date.';
  return errors;
}

/**
 * Whether the answer came from a published rule or from the platform default.
 *
 * `rateFor` returns `ruleId: null` when NO rule covers the moment, and then prices it from
 * `platform_settings.commissionPercent` — still reporting `scope: 'platform'`, `kind: 'percent'`.
 * So a null id is NOT "nothing found": it is a real, applicable rate with no rule behind it, and
 * calling it "no commission" or showing an empty screen would both be wrong.
 */
export const isPlatformDefault = (r: Pick<EffectiveRate, 'ruleId'>): boolean => r.ruleId === null;

/** Where the rate came from, in words. */
export function effectiveSource(r: Pick<EffectiveRate, 'ruleId' | 'scope'>): string {
  if (isPlatformDefault(r)) return 'The platform default from Settings — no published rate covers this moment.';
  if (r.scope === 'vendor') return "This vendor's own published rate.";
  if (r.scope === 'category') return "Their category's published rate — this vendor has none of their own.";
  return 'The platform-wide published rate.';
}

// ---------- ADM-27: one rate, many targets ----------

/**
 * The server's cap on one rollout (`MAX_BULK` in commission.controller.ts). Repeated here only to
 * refuse before sending; the DTO's `@ArrayMaxSize` is what actually enforces it.
 */
export const MAX_BULK = 200;

/** `BulkRuleDto` takes vendors or categories — never the platform, which is a single rate. */
export type BulkScope = 'vendor' | 'category';

export interface BulkForm {
  scope: BulkScope;
  vendorIds: string[];
  categoryIds: number[];
  kind: CommissionKind;
  /** Percent (0–100) for a percent rate, rupees for a flat one — as the single-rule form does. */
  value: string;
  effectiveFrom: string;
  note: string;
}

export const EMPTY_BULK_FORM: BulkForm = {
  scope: 'vendor', vendorIds: [], categoryIds: [], kind: 'percent', value: '', effectiveFrom: '', note: '',
};

/** One skipped target, exactly as `createMany` reports it. */
export interface BulkSkip {
  vendorId?: string;
  categoryId?: number;
  code: string;
  message: string;
}

/** The whole answer. Each target is published on its own, so a partial result is NORMAL here. */
export interface BulkResult {
  published: CommissionRule[];
  skipped: BulkSkip[];
  publishedCount: number;
  skippedCount: number;
}

/** Whichever list the chosen scope reads. The server ignores the other one. */
export function bulkTargets(f: BulkForm): Array<string | number> {
  return f.scope === 'vendor' ? f.vendorIds : f.categoryIds;
}

/** Tick or untick one target; returns a new form. Never mutates the one passed in. */
export function toggleBulkTarget(f: BulkForm, id: string | number): BulkForm {
  if (f.scope === 'vendor') {
    const on = f.vendorIds.includes(id as string);
    return { ...f, vendorIds: on ? f.vendorIds.filter((v) => v !== id) : [...f.vendorIds, id as string] };
  }
  const on = f.categoryIds.includes(id as number);
  return { ...f, categoryIds: on ? f.categoryIds.filter((c) => c !== id) : [...f.categoryIds, id as number] };
}

export type BulkField = 'targets' | 'value' | 'effectiveFrom';

/**
 * What is wrong with a rollout before it is sent.
 *
 * The value and date rules are the single-rule ones — same server, same `create` per target — so
 * they are delegated rather than restated, and cannot drift from the form beside them. What is
 * extra here is the target list: empty and over-the-cap are both things the server refuses, and
 * an admin should learn that before composing two hundred rows.
 */
export function bulkFormErrors(f: BulkForm, advancePercent: number): Partial<Record<BulkField, string>> {
  const errors: Partial<Record<BulkField, string>> = {};
  const targets = bulkTargets(f);

  if (targets.length === 0) {
    errors.targets = f.scope === 'vendor' ? 'Choose at least one vendor.' : 'Choose at least one category.';
  } else if (targets.length > MAX_BULK) {
    errors.targets = `At most ${MAX_BULK} at a time. Split this into smaller rollouts.`;
  } else if (new Set(targets).size !== targets.length) {
    errors.targets = 'Each vendor or category once, please.';
  }

  // The single-rule checks, reused exactly: one rate is being published, just to many targets.
  const single = formErrors(
    { scope: f.scope, categoryId: 'n/a', vendorId: 'n/a', kind: f.kind, value: f.value, effectiveFrom: f.effectiveFrom, note: f.note },
    advancePercent,
  );
  if (single.value) errors.value = single.value;
  if (single.effectiveFrom) errors.effectiveFrom = single.effectiveFrom;
  return errors;
}

/** The form as `BulkRuleDto` wants it. Only call this when `bulkFormErrors` is empty. */
export function toBulkBody(f: BulkForm): Record<string, unknown> {
  return {
    scope: f.scope,
    ...(f.scope === 'vendor' ? { vendorIds: f.vendorIds } : { categoryIds: f.categoryIds }),
    kind: f.kind,
    ...(f.kind === 'percent' ? { percent: Number(f.value.trim()) } : { fixedPaise: rupeesToPaise(f.value.trim()) }),
    ...(f.effectiveFrom ? { effectiveFrom: new Date(f.effectiveFrom).toISOString() } : {}),
    ...(f.note.trim() ? { note: f.note.trim() } : {}),
  };
}

/**
 * The outcome in one sentence.
 *
 * Partial is the ordinary case, not an error: each target is published independently, so some
 * moving and some not is a state the rules list already shows. The wording never calls a rollout
 * that published nothing a success.
 */
export function summariseBulk(r: Pick<BulkResult, 'publishedCount' | 'skippedCount'>): string {
  if (r.publishedCount === 0) return `Nothing was published. ${r.skippedCount} skipped — see the reasons below.`;
  if (r.skippedCount === 0) return `${r.publishedCount} published.`;
  return `${r.publishedCount} published, ${r.skippedCount} skipped — see the reasons below.`;
}

/** A skipped target in words: the server's own message, with its reason named when we know it. */
export function describeSkip(s: BulkSkip, nameOf: (s: BulkSkip) => string): string {
  return `${nameOf(s)} — ${RULE_ERRORS[s.code] ?? s.message}`;
}

/** The server's refusals, in words an admin can act on. */
export const RULE_ERRORS: Record<string, string> = {
  COMMISSION_OVERLAPS: 'Another rate for this already covers part of that period. End it first.',
  COMMISSION_BACKDATED: 'A rate can only start now or in the future.',
  COMMISSION_ABOVE_ADVANCE: 'Commission cannot be more than the advance, or the payout would be negative.',
  COMMISSION_CLOSED: 'This rate has already been ended.',
  CATEGORY_NOT_FOUND: 'That category no longer exists.',
  VENDOR_NOT_FOUND: 'That vendor no longer exists.',
};
