'use client';
import { rupees } from '@eventseva/app-shared';
import { CardSkeleton, Fact, PageHead, QueryView, RefreshingHint, TableHead, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { BASIS_NOTE, HEADLINES, type Revenue, type RevenueBreakdown } from '@/lib/revenue';

const BREAKDOWN_COLS: Col[] = [
  { label: 'Name' },
  { label: 'Bookings', num: true },
  { label: 'Gross booking value', num: true },
  { label: 'Commission earned', num: true },
];

/**
 * The platform's own numbers.
 *
 * Three figures sit at the top and they are **not** three views of one number:
 *
 *   *Gross booking value* is the size of the marketplace, counted on the day of each event.
 *   Almost none of it belongs to EventSeva.
 *
 *   *Collected* is money that actually arrived, counted on the day it arrived. An advance taken in
 *   March for a December wedding is March's.
 *
 *   *Platform income* is what EventSeva has actually earned — commission on bookings that have
 *   happened, plus promotions sold, less the discounts it funded itself. A confirmed booking that
 *   has not happened yet appears next to it as a forecast, never inside it.
 *
 * Each one carries the basis it is counted on, in words, because a dashboard where the reader has
 * to remember which number means what is a dashboard that will eventually be quoted wrong.
 */
export function RevenueView() {
  const { params, set } = useUrlState();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const state = useApiQuery<Revenue>('/v1/admin/revenue', { from, to });

  return (
    <div className="page">
      <PageHead title="Revenue" subtitle="What the marketplace booked, what EventSeva collected, and what it actually earned — kept apart.">
        <RefreshingHint show={state.refreshing} />
      </PageHead>

      <div className="box filters">
        <div className="field">
          <label htmlFor="rev-from">From</label>
          <input id="rev-from" type="date" className="input" value={from} onChange={(e) => set({ from: e.target.value || null })} />
        </div>
        <div className="field">
          <label htmlFor="rev-to">To</label>
          <input id="rev-to" type="date" className="input" value={to} onChange={(e) => set({ to: e.target.value || null })} />
        </div>
        <p className="hint">Up to a year at a time. Days that have not happened have no numbers.</p>
      </div>

      <QueryView state={state} skeleton={<CardSkeleton count={3} label="Loading revenue…" />}>
        {(r) => (
          <div className="stack">
            <section className="cards" aria-label="Headline figures">
              {HEADLINES.map((h) => (
                <article key={h.key} className="card">
                  <h3>{h.label}</h3>
                  <p className="big-number">{rupees(r.money[h.key])}</p>
                  <p className="small muted">{h.hint}</p>
                  {r.basis[h.key] ? <p className="hint">{BASIS_NOTE[r.basis[h.key]]}</p> : null}
                </article>
              ))}
            </section>

            <section className="box stack" aria-labelledby="rev-marketplace">
              <h3 id="rev-marketplace">The marketplace, on the event day</h3>
              <div className="facts">
                <Fact label="Booked (confirmed + completed)">{rupees(r.money.grossBookingValuePaise)}</Fact>
                <Fact label="Of which delivered">{rupees(r.money.deliveredValuePaise)}</Fact>
                <Fact label="Confirmed, still to happen">{rupees(r.money.confirmedValuePaise)}</Fact>
                <Fact label="Lost to cancellations">{rupees(r.money.lostValuePaise)}</Fact>
                <Fact label="Bookings">{r.counts.earningBookings}</Fact>
                <Fact label="Delivered">{r.counts.deliveredBookings}</Fact>
              </div>
            </section>

            <section className="box stack" aria-labelledby="rev-cash">
              <h3 id="rev-cash">Money that moved, on the day it moved</h3>
              <div className="facts">
                <Fact label="Advances">{rupees(r.money.advancesPaise)}</Fact>
                <Fact label="Balances">{rupees(r.money.balancesPaise)}</Fact>
                <Fact label="Deposits">{rupees(r.money.depositsPaise)}</Fact>
                <Fact label="Captured">{rupees(r.money.capturedPaise)}</Fact>
                <Fact label={`Refunded (${r.counts.refunds})`}>−{rupees(r.money.refundsPaise)}</Fact>
                <Fact label="Net collected">{rupees(r.money.netCollectedPaise)}</Fact>
              </div>
              <p className="hint">
                Deposits are the customer’s money being held, not revenue. They appear here because they moved, and nowhere in platform income
                because they were never earned.
              </p>
            </section>

            <section className="box stack" aria-labelledby="rev-vendors">
              <h3 id="rev-vendors">Owed to vendors</h3>
              <div className="facts">
                <Fact label="Paid out">{rupees(r.money.paidOutPaise)}</Fact>
                <Fact label="Scheduled">{rupees(r.money.payableScheduledPaise)}</Fact>
                <Fact label="Held">{rupees(r.money.payableHeldPaise)}</Fact>
                <Fact label="Dues deducted">{rupees(r.money.duesDeductedPaise)}</Fact>
              </div>
            </section>

            <section className="box stack" aria-labelledby="rev-income">
              <h3 id="rev-income">What EventSeva earned</h3>
              <div className="facts">
                <Fact label="Commission on delivered bookings">{rupees(r.money.commissionEarnedPaise)}</Fact>
                <Fact label={`Promotions sold (${r.counts.featuredPurchases})`}>{rupees(r.money.featuredPaise)}</Fact>
                <Fact label={`Discounts funded (${r.counts.couponRedemptions})`}>−{rupees(r.money.couponDiscountPaise)}</Fact>
                <Fact label="Platform income">{rupees(r.money.recognisedIncomePaise)}</Fact>
                <Fact label="Expected, not yet earned">{rupees(r.money.commissionExpectedPaise)}</Fact>
              </div>
              <p className="hint">
                Commission is recognised when the service has been delivered, not when the booking is confirmed — a confirmed booking can still be
                cancelled and refunded, and a figure that has to be taken back was never income.
              </p>
            </section>

            <section className="box stack" aria-labelledby="rev-cancel">
              <h3 id="rev-cancel">Cancellations</h3>
              <div className="facts">
                <Fact label="By the customer">{`${r.cancellations.byCustomer} · ${rupees(r.cancellations.byCustomerPaise)}`}</Fact>
                <Fact label="By the vendor">{`${r.cancellations.byVendor} · ${rupees(r.cancellations.byVendorPaise)}`}</Fact>
                <Fact label="Declined by the vendor">{r.cancellations.rejected}</Fact>
                <Fact label="Never answered">{r.cancellations.expired}</Fact>
                <Fact label="Refunded">{rupees(r.cancellations.refundedPaise)}</Fact>
                <Fact label="Vendor let the customer down">
                  {r.cancellations.vendorFailureRate === null ? (
                    <span className="hint">No bookings to measure</span>
                  ) : (
                    `${Math.round(r.cancellations.vendorFailureRate * 100)}%`
                  )}
                </Fact>
              </div>
              <p className="hint">
                Split by who caused it, because each leads somewhere different: a customer cancelling is a refund question, a vendor cancelling is a
                supply question, and never answering is a response-time question. One combined rate answers none of them.
              </p>
            </section>

            <Breakdown title="By category" rows={r.byCategory} />
            <Breakdown title="By city" rows={r.byCity} note="The event’s city — where the money was spent, which for a vendor working out of town is not where they are registered." />

            <section className="box stack" aria-labelledby="rev-months">
              <h3 id="rev-months">Month by month</h3>
              <div className="table-wrap">
                <table className="tbl">
                  <TableHead cols={[{ label: 'Month' }, { label: 'Bookings', num: true }, { label: 'Gross booking value', num: true }, { label: 'Commission earned', num: true }]} />
                  <tbody>
                    {r.monthly.map((m) => (
                      <tr key={m.month}>
                        <td className="nowrap">{m.month}</td>
                        <td className="num">{m.bookings}</td>
                        <td className="num">{rupees(m.grossPaise)}</td>
                        <td className="num">{rupees(m.commissionPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </QueryView>
    </div>
  );
}

function Breakdown({ title, rows, note }: { title: string; rows: RevenueBreakdown[]; note?: string }) {
  return (
    <section className="box stack" aria-label={title}>
      <h3>{title}</h3>
      {note ? <p className="hint">{note}</p> : null}
      {rows.length === 0 ? (
        <p className="muted">Nothing in this window.</p>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <TableHead cols={BREAKDOWN_COLS} />
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.name}</td>
                  <td className="num">{row.bookings}</td>
                  <td className="num">{rupees(row.grossPaise)}</td>
                  <td className="num">{rupees(row.commissionPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
