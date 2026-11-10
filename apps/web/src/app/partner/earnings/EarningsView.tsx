'use client';

// What a month earned, and where each payout is. The figures are the server's — the advance paid
// through EventSeva, minus the fee, plus what the customer pays the vendor directly at the event.
// Nothing here adds anything up.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { formatDay, rupees, shiftMonth, todayIst, type CommissionDues, type Earnings } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

const PAYOUT_TONE: Record<string, string> = {
  paid: 'badge-success',
  processing: 'badge-waiting',
  scheduled: 'badge-neutral',
  held: 'badge-waiting',
  failed: 'badge-danger',
};

/**
 * Commission owed to EventSeva on cash bookings — the money that comes off the next online payouts,
 * and the reason customers stop being offered cash once it is past the limit. Recording the cash
 * itself happens on the phone, standing in front of the customer; knowing where the account stands
 * is a desk job, which is why only this half is here.
 */
function CommissionDuesNotice() {
  const { t } = useTranslation();
  const { data } = usePartner<CommissionDues>('/v1/partner/commission-dues');
  if (!data?.openPaise) return null;
  const over = data.openPaise > data.limitPaise;
  return (
    <p className={`notice notice-${over ? 'warning' : 'info'}`}>
      <strong>{t('cash.duesTitle', { amount: rupees(data.openPaise) })}</strong>{' '}
      {t(over ? 'cash.duesOver' : 'cash.duesBody', { limit: rupees(data.limitPaise) })}
    </p>
  );
}

export function EarningsView() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(todayIst().slice(0, 7));
  const { data, error, loading } = usePartner<Earnings>('/v1/partner/earnings', { month });

  return (
    <div className="page stack">
      <div className="spread">
        <h1>{t('earnings.title')}</h1>
        <div className="row">
          <button type="button" className="chip" aria-label={t('calendar.prevMonth')} onClick={() => setMonth(shiftMonth(month, -1))}>
            ←
          </button>
          <strong>{formatDay(`${month}-01`).replace(/^\d+\s/, '')}</strong>
          <button
            type="button"
            className="chip"
            aria-label={t('calendar.nextMonth')}
            disabled={month >= todayIst().slice(0, 7)}
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            →
          </button>
        </div>
      </div>

      {loading && <RowsSkeleton count={4} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      <CommissionDuesNotice />

      {data && (
        <>
          <div className="grid">
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('earnings.monthEarnings')}</span>
              <strong className="price" style={{ fontSize: '1.5rem' }}>
                {rupees(data.payoutPaise)}
              </strong>
              <span className="tiny muted">{t('earnings.bookingsLine', { n: data.bookings })}</span>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('earnings.gross')}</span>
              <strong className="price">{rupees(data.grossPaise)}</strong>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('earnings.fee')}</span>
              <strong className="price">−{rupees(data.commissionPaise)}</strong>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('earnings.collectAtEvent')}</span>
              <strong className="price">{rupees(data.collectAtEventPaise)}</strong>
            </div>
          </div>

          <section className="stack" aria-labelledby="payouts-heading">
            <h2 id="payouts-heading">{t('earnings.payouts')}</h2>
            {data.payouts.length === 0 ? (
              <EmptyState icon="💸" compact title={t('earnings.noPayouts')} />
            ) : (
              <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">{t('booking.event')}</th>
                      <th scope="col">{t('booking.date')}</th>
                      <th scope="col">{t('earnings.sent')}</th>
                      <th scope="col" className="num">
                        {t('money.youReceive')}
                      </th>
                      <th scope="col">{t('bookingStatus.confirmed')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payouts.map((p) => (
                      <tr key={p.id}>
                        <td className="wrap">
                          <Link href={`/partner/bookings/${p.bookingId}`}>{p.eventTitle}</Link>
                        </td>
                        <td>{formatDay(p.day)}</td>
                        <td>{t('earnings.arrives', { day: formatDay(p.releaseAfter.slice(0, 10)) })}</td>
                        <td className="num price">{rupees(p.amountPaise)}</td>
                        <td>
                          <span className={`badge ${PAYOUT_TONE[p.status] ?? 'badge-neutral'}`}>
                            {t(`payoutStatus.${p.status}` as 'payoutStatus.paid')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="tiny muted">{t('earnings.payoutRule')}</p>
          </section>
        </>
      )}
    </div>
  );
}
