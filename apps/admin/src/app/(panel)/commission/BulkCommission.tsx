'use client';
// ADM-27 — one commission rate, many vendors or many categories.
//
// Two things about the server shape this screen before anything else.
//
// **Each target is published on its own.** `createMany` loops `create` per target and collects the
// outcomes, so a PARTIAL RESULT IS ORDINARY, not an error: one vendor with an overlapping rate does
// not refuse the rollout for the other ninety-nine. The response is
// `{ published, skipped, publishedCount, skippedCount }` and every skip names its target and why.
// So this screen never reports "done" — it reports what took and what did not.
//
// **Publishing is a money change.** The route carries `@StepUp()`, so the api client will ask for a
// fresh 2FA code; and the controller is `@AdminRoles('finance')`. Nothing here widens either — the
// button is behind the same `commission.manage` check the single-rule button already uses.
import { useState } from 'react';
import { ApiError, rupees } from '@eventseva/app-shared';
import { Button } from '@/components/Button';
import { FormField } from '@/components/FormField';
import { useShell } from '@/components/ShellContext';
import { useBusy } from '@/hooks/useBusy';
import { api } from '@/lib/api';
import {
  bulkFormErrors, bulkTargets, describeSkip, EMPTY_BULK_FORM, MAX_BULK, summariseBulk, toBulkBody, toggleBulkTarget,
  type BulkForm, type BulkResult, type BulkScope, type CommissionKind,
} from '@/lib/commission';
import { describeError } from '@/lib/errors';

interface Target { id: string | number; name: string }

export function BulkCommission({
  vendors,
  categories,
  advancePercent,
  onClose,
  onDone,
}: {
  vendors: { id: string; name: string }[];
  categories: { id: number; name: string }[];
  advancePercent: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useShell();
  const [form, setForm] = useState<BulkForm>(EMPTY_BULK_FORM);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [result, setResult] = useState<BulkResult | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // `useBusy` is what stops a second submit: the button is disabled and the call is not re-entered.
  const [busy, run] = useBusy();

  const errors = bulkFormErrors(form, advancePercent);
  const ready = Object.keys(errors).length === 0;
  const chosen = bulkTargets(form);
  const options: Target[] = form.scope === 'vendor' ? vendors : categories;
  const nameOf = (id: string | number) => options.find((o) => o.id === id)?.name ?? String(id);

  function submit() {
    if (!ready || busy) return;
    setFailed(null);
    void run(async () => {
      try {
        // Nothing is claimed until this resolves; the wording below is built from ITS counts.
        const res = await api.post<BulkResult>('/v1/admin/commission/rules/bulk', toBulkBody(form));
        setResult(res);
        if (res.publishedCount > 0) toast.success(summariseBulk(res));
        else toast.error(summariseBulk(res));
        onDone();
      } catch (err) {
        // A whole-request failure (validation, 2FA refused, network) — distinct from per-target skips.
        setFailed(err instanceof ApiError ? describeError(err) : describeError(err));
      }
    });
  }

  // ---------- after the call: what took and what did not ----------
  if (result) {
    return (
      <section className="box stack" aria-labelledby="bulk-result-title" data-testid="bulk-result">
        <h2 id="bulk-result-title">Rollout result</h2>
        <p className={result.publishedCount > 0 ? undefined : 'small'} role="status">
          {summariseBulk(result)}
        </p>
        {result.skippedCount > 0 ? (
          <>
            <h3 className="small">Not published</h3>
            <ul className="stack" style={{ margin: 0 }}>
              {result.skipped.map((s) => (
                <li key={`${s.vendorId ?? s.categoryId}`} className="small">
                  {describeSkip(s, (x) => nameOf(x.vendorId ?? x.categoryId ?? ''))}
                </li>
              ))}
            </ul>
            <p className="small muted">
              A skip is almost always a rate already covering part of that period. End the existing rate, then roll out again
              for just those targets.
            </p>
          </>
        ) : null}
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    );
  }

  // ---------- step 2: review exactly what is about to happen ----------
  if (step === 'review') {
    const rate = form.kind === 'percent' ? `${Number(form.value.trim())}%` : `${rupees(Number(form.value.trim()) * 100)} a booking`;
    return (
      <section className="box stack" aria-labelledby="bulk-review-title" data-testid="bulk-review">
        <h2 id="bulk-review-title">Review this rollout</h2>
        <p>
          <strong>{rate}</strong> to <strong>{chosen.length}</strong> {form.scope === 'vendor' ? 'vendor(s)' : 'category(ies)'},
          starting {form.effectiveFrom ? new Date(form.effectiveFrom).toLocaleString('en-IN') : 'now'}.
          {form.note.trim() ? ` Note: “${form.note.trim()}”.` : ''}
        </p>
        <ul className="stack" style={{ margin: 0, maxHeight: '16rem', overflowY: 'auto' }}>
          {chosen.map((id) => (
            <li key={String(id)} className="small">
              {nameOf(id)}
            </li>
          ))}
        </ul>
        <p className="small muted">
          Each one is published separately. Any that already have an overlapping rate are skipped and named afterwards — the
          rest still go through. Rates cannot be edited later, only ended.
        </p>
        {failed ? (
          <p className="small" role="alert" data-testid="bulk-error">
            {failed}
          </p>
        ) : null}
        <div className="btn-row">
          <Button type="button" className="btn btn-primary" busy={busy} busyLabel="Publishing…" onClick={submit}>
            {failed ? 'Try again' : `Publish to ${chosen.length}`}
          </Button>
          <button type="button" className="btn" disabled={busy} onClick={() => setStep('edit')}>
            Go back
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    );
  }

  // ---------- step 1: compose ----------
  return (
    <section className="box stack" aria-labelledby="bulk-title" data-testid="bulk-commission">
      <h2 id="bulk-title">Roll one rate out to many</h2>
      <p className="small muted">
        The same rate, published separately for each target. Up to {MAX_BULK} at a time. A rate never starts in the past and
        can never be edited afterwards — only ended.
      </p>

      <FormField id="bulk-scope" label="Apply to">
        <select
          value={form.scope}
          onChange={(e) => setForm({ ...EMPTY_BULK_FORM, kind: form.kind, value: form.value, scope: e.target.value as BulkScope })}
        >
          <option value="vendor">Vendors</option>
          <option value="category">Categories</option>
        </select>
      </FormField>

      <FormField id="bulk-targets" label={form.scope === 'vendor' ? 'Vendors' : 'Categories'} error={errors.targets}>
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: '18rem', overflowY: 'auto' }}>
          {options.map((o) => (
            <li key={String(o.id)}>
              <label className="btn-row" style={{ gap: '0.6rem', alignItems: 'baseline' }}>
                <input
                  type="checkbox"
                  checked={(chosen as Array<string | number>).includes(o.id)}
                  aria-label={o.name}
                  onChange={() => setForm(toggleBulkTarget(form, o.id))}
                />
                <span>{o.name}</span>
              </label>
            </li>
          ))}
        </ul>
      </FormField>
      <p className="small muted">{chosen.length} chosen.</p>

      <FormField id="bulk-kind" label="Kind">
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CommissionKind, value: '' })}>
          <option value="percent">A percentage of the booking</option>
          <option value="fixed">A flat amount per booking</option>
        </select>
      </FormField>

      <FormField
        id="bulk-value"
        label={form.kind === 'percent' ? 'Percentage' : 'Amount (₹)'}
        error={errors.value}
        hint={form.kind === 'percent' ? `At most the ${advancePercent}% advance.` : 'Never more than the booking it comes out of.'}
      >
        <input inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
      </FormField>

      <FormField id="bulk-from" label="Starts" error={errors.effectiveFrom} hint="Leave empty to start now.">
        <input type="datetime-local" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} />
      </FormField>

      <FormField id="bulk-note" label="Note (optional)" hint="Why this rollout exists — read by whoever looks at this in a year.">
        <input value={form.note} maxLength={300} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </FormField>

      <div className="btn-row">
        <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => setStep('review')}>
          Review {chosen.length ? `${chosen.length} change(s)` : 'changes'}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
      {!ready ? <p className="small muted">Fix the fields above to continue.</p> : null}
    </section>
  );
}
