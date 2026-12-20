'use client';
import { useState } from 'react';
import { ApiError, formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog, FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { useShell } from '@/components/ShellContext';
import { Button } from '@/components/Button';
import { EmptyState, PageHead, QueryView, RefreshingHint, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { api } from '@/lib/api';
import {
  EMPTY_FORM, formErrors, isLive, rateSummary, rateTarget, RULE_ERRORS, SCOPE_LABELS, toCreateBody,
  type CommissionForm, type CommissionRule, type CommissionRules, type CommissionScope,
} from '@/lib/commission';
import { can } from '@/lib/roles';
import { BulkCommission } from './BulkCommission';
import { EffectiveLookup } from './EffectiveLookup';


/** Ids and names for the two pickers; see AdminLookupController. */
interface Lookup {
  categories: { id: number; name: string }[];
  cities: { id: number; name: string }[];
  vendors: { id: string; name: string }[];
}

interface Settings {
  advancePercent: number;
  commissionPercent: number;
}

const colsFor = (manage: boolean): Col[] => [
  { label: 'Applies to' },
  { label: 'Rate', num: true },
  { label: 'From' },
  { label: 'Until' },
  { label: 'Bookings charged', num: true },
  { label: 'Note' },
  ...(manage ? [{ label: 'Action' }] : []),
];

/**
 * What EventSeva charges: platform-wide, per category or per vendor, each over its own period.
 *
 * Two things on this screen are deliberate and worth reading before changing it.
 *
 * **A rate is never edited.** It is published with a start, and ended by closing it. The numbers on
 * a rule are the reason a booking was charged what it was charged, and a booking that has already
 * happened must keep its reason — so the only change a row allows is an end date.
 *
 * **A rate never starts in the past.** Backdating would silently rewrite what bookings taken this
 * morning *would have* been charged, and the history on this page would then show something that
 * never happened. The API refuses it; the form says so before the admin presses the button.
 */
export function CommissionView() {
  const { session } = useShell();
  const role = session.admin.role;
  const manage = can(role, 'commission.manage');

  const rules = useApiQuery<CommissionRules>('/v1/admin/commission/rules');
  const targets = useApiQuery<Lookup>(manage ? '/v1/admin/lookup' : null);
  // Only a super admin can read platform settings; finance gets the fallback below instead of a 403.
  const settings = useApiQuery<Settings>(role === 'super' ? '/v1/admin/settings' : null);
  const advancePercent = settings.data?.advancePercent ?? 25;

  const [creating, setCreating] = useState(false);
  /** ADM-27: the bulk rollout panel, open or not. */
  const [bulk, setBulk] = useState(false);
  const [closing, setClosing] = useState<CommissionRule | null>(null);
  const [form, setForm] = useState<CommissionForm>(EMPTY_FORM);
  const errors = formErrors(form, advancePercent);
  const set = <K extends keyof CommissionForm>(k: K, v: CommissionForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const reload = () => {
    rules.reload();
    setCreating(false);
    setClosing(null);
  };

  return (
    <div className="page">
      <PageHead
        title="Commission rates"
        subtitle="What EventSeva charges. The most specific rate wins: a vendor's own, then their category's, then the platform's."
      >
        <RefreshingHint show={rules.refreshing} />
        {manage ? (
          <Button
            onClick={() => {
              setForm(EMPTY_FORM);
              setCreating(true);
            }}
          >
            Publish a rate
          </Button>
        ) : null}
        {/* ADM-27. Same `commission.manage` gate as the single-rule button — no widening. */}
        {manage ? (
          <Button className="btn btn-outline-royal" aria-pressed={bulk} onClick={() => setBulk((b) => !b)}>
            Roll out to many
          </Button>
        ) : null}
      </PageHead>

      <div className="note">
        <span>
          <b>A rate only ever applies to bookings taken after it starts.</b> Every booking stores the commission it was charged and the rate it came
          from, so changing or ending a rate here never moves money that has already been taken. A rate cannot be edited — end it and publish the
          next one.
        </span>
      </div>

      {/* ADM-28. A read, so it is gated by the section itself (finance and super only) rather than
          by `commission.manage`, which is for changes. Everyone who can see this page can see it. */}
      <EffectiveLookup vendors={targets.data?.vendors ?? []} />

      {/* ADM-27. Inline rather than a modal: a rollout review can run to two hundred names, and a
          dialog is the wrong shape for a list somebody has to actually read before confirming. */}
      {manage && bulk ? (
        <BulkCommission
          vendors={targets.data?.vendors ?? []}
          categories={targets.data?.categories ?? []}
          advancePercent={advancePercent}
          onClose={() => setBulk(false)}
          onDone={rules.reload}
        />
      ) : null}

      <QueryView
        state={rules}
        skeleton={<TableSkeleton cols={colsFor(manage)} label="Loading rates…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          <EmptyState title="No rates published">
            Every booking is charged the platform default from Settings until a rate is published here.
          </EmptyState>
        }
      >
        {(data) => (
          <div className="table-wrap">
            <table className="tbl">
              <TableHead cols={colsFor(manage)} />
              <tbody>
                {data.items.map((r) => {
                  const live = r.live ?? isLive(r);
                  return (
                    <tr key={r.id} data-live={live ? 'true' : undefined}>
                      <td>
                        <span className="cell-main">{rateTarget(r)}</span>
                        <span className="cell-sub">{SCOPE_LABELS[r.scope]}</span>
                      </td>
                      <td className="num">{rateSummary(r, rupees)}</td>
                      <td className="nowrap">{formatDateTime(r.effectiveFrom, 'en')}</td>
                      <td className="nowrap">{r.effectiveTo ? formatDateTime(r.effectiveTo, 'en') : live ? 'Until ended' : '—'}</td>
                      <td className="num">{r.bookingsCharged ?? 0}</td>
                      <td>{r.note ?? '—'}</td>
                      {manage ? (
                        <td>
                          {live && !r.effectiveTo ? (
                            <Button className="btn btn-ghost" onClick={() => setClosing(r)}>
                              End now
                            </Button>
                          ) : (
                            <span className="hint">{r.effectiveTo ? 'Ended' : 'Not started'}</span>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>

      {creating ? (
        <FormDialog
          title="Publish a commission rate"
          confirmLabel="Publish"
          busyLabel="Publishing…"
          valid={Object.keys(errors).length === 0}
          successMessage="Rate published."
          describeError={(e) => (e instanceof ApiError ? (RULE_ERRORS[e.code] ?? null) : null)}
          onConfirm={() => api.post('/v1/admin/commission/rules', toCreateBody(form))}
          onClose={() => setCreating(false)}
          onDone={reload}
        >
          {(tried) => (
            <>
              <FormField id="scope" label="Applies to">
                <select
                  value={form.scope}
                  onChange={(e) => setForm({ ...EMPTY_FORM, kind: form.kind, scope: e.target.value as CommissionScope })}
                >
                  {(['platform', 'category', 'vendor'] as CommissionScope[]).map((s) => (
                    <option key={s} value={s}>
                      {SCOPE_LABELS[s]}
                    </option>
                  ))}
                </select>
              </FormField>

              {form.scope === 'category' ? (
                <FormField id="categoryId" label="Category" error={tried ? errors.target : undefined}>
                  <select value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                    <option value="">Choose a category…</option>
                    {(targets.data?.categories ?? []).map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </FormField>
              ) : null}

              {form.scope === 'vendor' ? (
                <FormField id="vendorId" label="Vendor" error={tried ? errors.target : undefined} hint="Approved vendors, by name.">
                  <select value={form.vendorId} onChange={(e) => set('vendorId', e.target.value)}>
                    <option value="">Choose a vendor…</option>
                    {(targets.data?.vendors ?? []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </FormField>
              ) : null}

              <FormField id="kind" label="Kind">
                <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CommissionForm['kind'], value: '' })}>
                  <option value="percent">A percentage of the booking</option>
                  <option value="fixed">A flat amount per booking</option>
                </select>
              </FormField>

              <FormField
                id="value"
                label={form.kind === 'percent' ? 'Percentage' : 'Amount (₹)'}
                error={tried ? errors.value : undefined}
                hint={form.kind === 'percent' ? `At most the ${advancePercent}% advance.` : 'Never more than the booking it comes out of.'}
              >
                <input inputMode="decimal" value={form.value} onChange={(e) => set('value', e.target.value)} />
              </FormField>

              <FormField id="effectiveFrom" label="Starts" error={tried ? errors.effectiveFrom : undefined} hint="Leave empty to start now.">
                <input type="datetime-local" value={form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} />
              </FormField>

              <FormField id="note" label="Note (optional)" hint="Why this rate exists — read by whoever looks at this in a year.">
                <input value={form.note} maxLength={300} onChange={(e) => set('note', e.target.value)} />
              </FormField>
            </>
          )}
        </FormDialog>
      ) : null}

      {closing ? (
        <ActionDialog
          title={`End the ${rateSummary(closing, rupees)} rate for ${rateTarget(closing)}?`}
          confirmLabel="End this rate"
          successMessage="Rate ended."
          description="Bookings taken from now on fall back to the next most specific rate, or to the platform default. Bookings already taken keep the commission they were charged."
          onConfirm={() => api.post(`/v1/admin/commission/rules/${closing.id}/close`, {})}
          onClose={() => setClosing(null)}
          onDone={reload}
        />
      ) : null}
    </div>
  );
}
