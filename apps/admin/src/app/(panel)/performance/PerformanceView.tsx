'use client';
import Link from 'next/link';
import { rupees } from '@eventseva/app-shared';
import { useShell } from '@/components/ShellContext';
import { ClearFilters, EmptyState, PageHead, Pager, QueryView, RefreshingHint, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { METRICS, metricText, type PerformancePage, type VendorScore } from '@/lib/revenue';
import { canView } from '@/lib/roles';

const COLS: Col[] = [
  { label: 'Vendor' },
  { label: 'Bookings', num: true },
  { label: 'Gross', num: true },
  ...METRICS.map((m) => ({ label: m.label, num: true })),
];

/**
 * Vendor scorecards.
 *
 * **A dash is not a zero.** Every metric needs a minimum number of observations before it will say
 * anything, and below that it shows "—" with the sample count behind it rather than a figure. A
 * vendor with three bookings, one of which a customer cancelled, does not have a 33% cancellation
 * rate; they have three bookings, and marking them down for that would punish them for being new.
 *
 * There is deliberately **no overall score**. A composite would have to decide what a missing
 * metric is worth, and every answer to that is wrong for somebody — the vendor in a category that
 * never produces a delivery run most of all.
 */
export function PerformanceView() {
  const { session } = useShell();
  const { params, set, hrefWith } = useUrlState();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const sort = (['bookings', 'rating', 'cancellations'] as const).find((s) => s === params.get('sort')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<PerformancePage>('/v1/admin/performance', { from, to, sort, page });
  const vendorLinks = canView(session.admin.role, 'vendors');

  return (
    <div className="page">
      <PageHead title="Vendor performance" subtitle="How vendors are actually doing, with every formula written down and blanks where there is not enough to say.">
        <RefreshingHint show={state.refreshing} />
      </PageHead>

      <div className="note">
        <span>
          <b>“—” means not enough data, not zero.</b> Each column needs a minimum number of observations before it will state a figure, so a vendor
          who joined last month is not marked down for having no history.
        </span>
      </div>

      <div className="box filters">
        <div className="field">
          <label htmlFor="perf-from">From</label>
          <input id="perf-from" type="date" className="input" value={from} onChange={(e) => set({ from: e.target.value || null, page: null })} />
        </div>
        <div className="field">
          <label htmlFor="perf-to">To</label>
          <input id="perf-to" type="date" className="input" value={to} onChange={(e) => set({ to: e.target.value || null, page: null })} />
        </div>
        <div className="field">
          <label htmlFor="perf-sort">Worst first by</label>
          <select id="perf-sort" className="select" value={sort} data-active={sort ? 'true' : undefined} onChange={(e) => set({ sort: e.target.value || null, page: null })}>
            <option value="">Busiest</option>
            <option value="cancellations">Cancellations</option>
            <option value="rating">Rating</option>
          </select>
        </div>
        <ClearFilters show={!!(from || to || sort)} onClear={() => set({ from: null, to: null, sort: null, page: null })} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} label="Loading scorecards…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="No vendors in this window">Nobody had a booking between these dates.</EmptyState>}
      >
        {(data) => (
          <>
            <p className="small muted">
              {data.from} to {data.to}, counted on the day of the event.
            </p>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={COLS} />
                <tbody>
                  {data.items.map((v) => (
                    <Row key={v.id} v={v} link={vendorLinks} />
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} hasMore={data.hasMore} count={data.items.length} pageSize={25} hrefFor={(p) => hrefWith({ page: p })} />

            <section className="box stack" aria-labelledby="perf-formulas">
              <h3 id="perf-formulas">How each column is worked out</h3>
              <dl className="defs small">
                {METRICS.map((m) => (
                  <div key={m.key}>
                    <dt>{m.label}</dt>
                    <dd>
                      {m.formula} · at least {data.minSample[m.key]} observation{data.minSample[m.key] === 1 ? '' : 's'}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </>
        )}
      </QueryView>
    </div>
  );
}

function Row({ v, link }: { v: VendorScore; link: boolean }) {
  return (
    <tr>
      <td>
        {link ? <Link href={`/vendors/${v.id}`}>{v.name}</Link> : <span className="cell-main">{v.name}</span>}
        <span className="cell-sub">
          {v.category ?? '—'} · {v.city ?? '—'}
        </span>
      </td>
      <td className="num">
        {v.bookings}
        <span className="cell-sub">{v.completed} done</span>
      </td>
      <td className="num">{rupees(v.grossPaise)}</td>
      {METRICS.map((m) => {
        const t = metricText(v[m.key], m.kind);
        return (
          <td key={m.key} className="num" title={t.title}>
            <span className={t.dim ? 'hint' : undefined}>{t.text}</span>
          </td>
        );
      })}
    </tr>
  );
}
