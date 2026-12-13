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

/** The server's refusals, in words an admin can act on. */
export const RULE_ERRORS: Record<string, string> = {
  COMMISSION_OVERLAPS: 'Another rate for this already covers part of that period. End it first.',
  COMMISSION_BACKDATED: 'A rate can only start now or in the future.',
  COMMISSION_ABOVE_ADVANCE: 'Commission cannot be more than the advance, or the payout would be negative.',
  COMMISSION_CLOSED: 'This rate has already been ended.',
  CATEGORY_NOT_FOUND: 'That category no longer exists.',
  VENDOR_NOT_FOUND: 'That vendor no longer exists.',
};
