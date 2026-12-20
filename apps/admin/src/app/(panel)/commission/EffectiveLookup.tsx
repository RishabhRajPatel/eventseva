'use client';
// ADM-28 — what one vendor is actually charged, now or on any past day.
//
// The question this answers is a support call: "why was this booking charged 12% on 3 March".
// `rateFor` resolves the rules covering that instant by specificity — the vendor's own, then their
// category's, then the platform's — and the database's overlap constraint makes "take the first"
// exact rather than a guess.
//
// THE ONE THING NOT TO GET WRONG: **`ruleId: null` is an answer, not an absence.** When no
// published rule covers the moment, the server still returns an applicable rate, priced from
// `platform_settings.commissionPercent`, reporting scope 'platform' and kind 'percent'. Showing an
// empty state there — or the words "no commission" — would be false twice over.
//
// `at` IN THE PAST IS THE POINT, which is why there is no backdating guard here. Publishing
// refuses a past date; this must accept one.
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { Button } from '@/components/Button';
import { FormField } from '@/components/FormField';
import { QueryView } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import {
  effectiveErrors, effectiveQuery, effectiveSource, isPlatformDefault, rateSummary, SCOPE_LABELS,
  type EffectiveRate,
} from '@/lib/commission';

export function EffectiveLookup({ vendors }: { vendors: { id: string; name: string }[] }) {
  // What the form holds, and what has actually been asked for — kept apart so the request only
  // changes when "Look up" is pressed, not on every keystroke.
  const [vendorId, setVendorId] = useState('');
  const [at, setAt] = useState('');
  const [asked, setAsked] = useState<{ vendorId: string; at: string } | null>(null);
  const [tried, setTried] = useState(false);

  const errors = effectiveErrors(vendorId, at);
  const ready = Object.keys(errors).length === 0;

  // `useApiQuery` skips the request entirely while the path is null, so nothing is sent until asked.
  const state = useApiQuery<EffectiveRate>(
    asked ? '/v1/admin/commission/effective' : null,
    asked ? effectiveQuery(asked.vendorId, asked.at) : {},
  );

  function look() {
    setTried(true);
    if (!ready) return;
    setAsked({ vendorId, at });
  }

  return (
    <section className="box stack" aria-labelledby="effective-title" data-testid="effective-lookup">
      <h2 id="effective-title">What is a vendor charged?</h2>
      <p className="small muted">
        The rate in force for one vendor, now or on a day that has passed. The most specific wins: their own rate, then
        their category&apos;s, then the platform&apos;s.
      </p>

      <FormField id="effective-vendor" label="Vendor" error={tried ? errors.vendorId : undefined}>
        <select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
          <option value="">Choose a vendor…</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </FormField>

      <FormField
        id="effective-at"
        label="On (optional)"
        error={tried ? errors.at : undefined}
        hint="Leave empty for right now. A past date answers what a booking taken then was charged."
      >
        <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </FormField>

      <div className="btn-row">
        <Button type="button" className="btn btn-primary" onClick={look}>
          Look up
        </Button>
        {asked ? (
          <button type="button" className="btn" onClick={() => setAsked(null)}>
            Clear
          </button>
        ) : null}
      </div>

      {asked ? (
        <QueryView
          state={state}
          skeleton={<p className="small muted">Looking up the rate…</p>}
          // `QueryView` renders ErrorState with its own retry; `notFound` is the sentence it shows
          // for a 404, which here means the vendor list was stale.
          notFound="That vendor no longer exists. Reload the page and pick another."
        >
          {(r) => (
            <div className="stack" data-testid="effective-result">
              <p>
                <strong>{r.vendorName}</strong> is charged <strong>{rateSummary(r, rupees)}</strong> as of{' '}
                {formatDateTime(r.at, 'en')}.
              </p>
              <p className="small">{effectiveSource(r)}</p>
              <dl className="stack small" style={{ margin: 0 }}>
                <div>
                  <dt className="cell-sub">Scope</dt>
                  <dd>{SCOPE_LABELS[r.scope]}</dd>
                </div>
                <div>
                  <dt className="cell-sub">Rule</dt>
                  {/* No rule id is shown as what it means, never as a blank or a dash. */}
                  <dd>{isPlatformDefault(r) ? 'No published rate — the Settings default' : r.ruleId}</dd>
                </div>
              </dl>
              <p className="small muted">
                {/* Said plainly: this endpoint returns the resolved rate only. Periods, notes and who
                    published a rule live on the rates table above. */}
                This is the resolved rate. The period it runs for, its note and who published it are on the rates list
                above.
              </p>
            </div>
          )}
        </QueryView>
      ) : null}
    </section>
  );
}
