'use client';
// ADM-13 — one vendor's scorecard, drilled into from the row it was read on.
//
// `PerformanceService.vendor` runs the SAME query as the list, filtered to one id — its own comment
// says "literally the same code path … so the detail page can never disagree with the row it was
// opened from". So this screen reuses `METRICS` and `metricText` rather than restating a formula;
// anything else would reintroduce exactly the drift the server took care to prevent.
//
// TWO THINGS THE CONTRACT FORCES:
//
//  1. **The response is one of two shapes.** A vendor with bookings gives a full `VendorScore`; a
//     vendor with none gives `{ id, from, to, minSample, bookings: 0, note }` and nothing else —
//     no name, no metrics. "Not '0% cancellations' — no bookings at all. The difference is the
//     whole point." So the no-bookings case is its own screen, not a scorecard full of dashes.
//  2. **A DASH IS NOT A ZERO.** Each metric carries `{ value, sample, min, enough }`, and below
//     `min` the server sends `value: null`. `metricText` renders that as "—" with how far off the
//     sample is. A measured zero still reads as zero.
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { QueryView } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import {
  hasScore, isVendorId, METRICS, metricText, performancePath, scoreQuery, type VendorScoreDetail,
} from '@/lib/revenue';

export function VendorScorecard({
  vendorId,
  vendorName,
  from,
  to,
  onClose,
}: {
  vendorId: string;
  vendorName: string;
  from: string;
  to: string;
  onClose: () => void;
}) {
  // A malformed id would be a 400 from ParseUUIDPipe; skip the request rather than spend it.
  const valid = isVendorId(vendorId);
  const state = useApiQuery<VendorScoreDetail>(valid ? performancePath(vendorId) : null, scoreQuery(from, to));

  return (
    <section className="box stack" aria-labelledby="scorecard-title" data-testid="vendor-scorecard">
      <div className="btn-row" style={{ justifyContent: 'space-between' }}>
        <h2 id="scorecard-title">{vendorName}</h2>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </div>

      {!valid ? (
        <p className="small" role="alert">
          That vendor id is not readable. Reload the page and open the row again.
        </p>
      ) : (
        <QueryView
          state={state}
          skeleton={<p className="small muted">Loading this vendor&apos;s scorecard…</p>}
          notFound="That vendor no longer exists."
        >
          {(d) =>
            !hasScore(d) ? (
              // The no-bookings shape: say what it means, and show the window it means it for.
              <div className="stack" data-testid="scorecard-none">
                <p>{d.note}</p>
                <p className="small muted">
                  {d.from} to {d.to}, counted on the day of the event. Nothing is marked down — there is simply nothing to
                  measure. Widen the dates to see earlier work.
                </p>
              </div>
            ) : (
              <div className="stack" data-testid="scorecard-metrics">
                <p className="small muted">
                  {d.category ?? '—'} · {d.city ?? '—'} · {d.status}
                  {d.approvedAt ? ` · approved ${formatDateTime(d.approvedAt, 'en')}` : ''}
                </p>

                {/* Counts: plain numbers, where a zero genuinely means zero. */}
                <dl className="defs small" data-testid="scorecard-counts">
                  <div>
                    <dt>Bookings</dt>
                    <dd>{d.bookings}</dd>
                  </div>
                  <div>
                    <dt>Completed</dt>
                    <dd>{d.completed}</dd>
                  </div>
                  <div>
                    <dt>Accepted</dt>
                    <dd>{d.accepted}</dd>
                  </div>
                  <div>
                    <dt>Declined</dt>
                    <dd>{d.rejected}</dd>
                  </div>
                  <div>
                    <dt>Never answered</dt>
                    <dd>{d.expired}</dd>
                  </div>
                  <div>
                    <dt>Cancelled by vendor</dt>
                    <dd>{d.cancelledByVendor}</dd>
                  </div>
                  <div>
                    <dt>Booked value</dt>
                    <dd>{rupees(d.grossPaise)}</dd>
                  </div>
                  <div>
                    <dt>Reviews</dt>
                    <dd>{d.reviewCount}</dd>
                  </div>
                </dl>

                {/* Metrics: the same seven, by the same formulas, with the same dash rule. */}
                <table className="tbl" data-testid="scorecard-table">
                  <thead>
                    <tr>
                      <th scope="col">Measure</th>
                      <th scope="col" className="num">
                        Value
                      </th>
                      <th scope="col">Based on</th>
                    </tr>
                  </thead>
                  <tbody>
                    {METRICS.map((metric) => {
                      const t = metricText(d[metric.key], metric.kind);
                      const s = d[metric.key];
                      return (
                        <tr key={metric.key} data-testid={`metric-${metric.key}`}>
                          <td>
                            <span className="cell-main">{metric.label}</span>
                            <span className="cell-sub">{metric.formula}</span>
                          </td>
                          <td className="num" title={t.title}>
                            <span className={t.dim ? 'hint' : undefined}>{t.text}</span>
                          </td>
                          <td className="small">
                            {/* The sample is shown either way, so a dash explains itself. */}
                            {s ? `${s.sample} of ${s.min} needed` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <p className="small muted">
                  <b>“—” means not enough data, not zero.</b> A new vendor is not marked down for having no history.
                </p>
              </div>
            )
          }
        </QueryView>
      )}
    </section>
  );
}
