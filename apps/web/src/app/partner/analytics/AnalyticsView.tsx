'use client';

// Who looked, who asked, who booked, and what it came to — over a week, a month or a quarter.
//
// Every figure is the server's. The one thing worth saying twice, because it is the thing a vendor
// will otherwise think is a bug: the money here counts bookings by the day they were *made*, and
// the Earnings page counts them by the event day, because that is when a payout falls due. Both
// are right, and the notice below says so where the vendor is looking at the number.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { formatDay, rupees, todayIst, type VendorAnalytics } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

const WINDOWS = [7, 30, 90] as const;

const back = (days: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

export function AnalyticsView() {
  const { t } = useTranslation();
  const [days, setDays] = useState<number>(30);
  const to = todayIst();
  const from = back(days - 1);
  const { data, error, loading } = usePartner<VendorAnalytics>('/v1/partner/analytics', { from, to });

  return (
    <div className="page stack">
      <div className="spread">
        <h1>{t('analytics.title')}</h1>
        <div className="row" role="group" aria-label={t('analytics.title')}>
          {WINDOWS.map((n) => (
            <button key={n} type="button" className="chip" aria-pressed={days === n} onClick={() => setDays(n)}>
              {t('analytics.lastDays', { n })}
            </button>
          ))}
        </div>
      </div>

      {loading && <RowsSkeleton count={4} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      {data && (
        <>
          <div className="grid">
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('analytics.views')}</span>
              <strong className="price" style={{ fontSize: '1.5rem' }} data-testid="analytics-views">
                {data.views.views}
              </strong>
              <span className="tiny muted">{t('analytics.viewerDays', { count: data.views.viewerDays })}</span>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('analytics.enquiries')}</span>
              <strong className="price">{data.enquiries}</strong>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('analytics.bookings')}</span>
              <strong className="price">{data.bookings.made}</strong>
            </div>
            <div className="card stack" style={{ gap: '0.25rem' }}>
              <span className="small muted">{t('analytics.payout')}</span>
              <strong className="price" data-testid="analytics-payout">
                {rupees(data.payoutPaise)}
              </strong>
            </div>
          </div>

          <section className="stack" aria-labelledby="funnel-heading">
            <h2 id="funnel-heading">{t('analytics.funnelTitle')}</h2>
            <div className="table-scroll">
              <table className="data">
                <tbody>
                  <tr>
                    <th scope="row">{t('analytics.funnelViewers')}</th>
                    <td className="num">{data.funnel.viewerDays}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t('analytics.funnelEnquiries')}</th>
                    <td className="num">
                      {data.funnel.enquiryPercent === null ? '—' : t('analytics.ofTheAbove', { n: data.funnel.enquiries, percent: data.funnel.enquiryPercent })}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">{t('analytics.funnelBookings')}</th>
                    <td className="num">
                      {data.funnel.bookingPercent === null ? '—' : t('analytics.ofTheAbove', { n: data.funnel.bookings, percent: data.funnel.bookingPercent })}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="tiny muted">{t('analytics.moneyBasis')}</p>
          </section>

          <DailyTable data={data} />

          <section className="stack" aria-labelledby="top-heading">
            <h2 id="top-heading">{t('analytics.topServices')}</h2>
            {data.topServices.length === 0 ? (
              <EmptyState icon="📊" compact title={t('analytics.noServices')} />
            ) : (
              <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">{t('analytics.topServices')}</th>
                      <th scope="col" className="num">
                        {t('analytics.bookings')}
                      </th>
                      <th scope="col" className="num">
                        {t('analytics.payout')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topServices.map((s) => (
                      <tr key={s.id} data-testid={`analytics-service-${s.id}`}>
                        <td className="wrap">{s.title}</td>
                        <td className="num">{s.bookings}</td>
                        <td className="num price">{rupees(s.payoutPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <p className="tiny muted">{t('analytics.range', { from: formatDay(data.from), to: formatDay(data.to) })}</p>
        </>
      )}
    </div>
  );
}

/**
 * Day by day, as a table rather than a chart. A table reads out loud, copies into a spreadsheet and
 * needs no library; the days with nothing on them are dropped so a quiet quarter is not ninety rows
 * of zeroes, and the heading says how many were left out.
 */
function DailyTable({ data }: { data: VendorAnalytics }) {
  const { t } = useTranslation();
  const busy = data.daily.filter((d) => d.views || d.enquiries || d.bookings);
  return (
    <section className="stack" aria-labelledby="daily-heading">
      <h2 id="daily-heading">{t('analytics.perDay')}</h2>
      {busy.length === 0 ? (
        <EmptyState icon="📈" compact title={t('analytics.noViews')} />
      ) : (
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">{t('booking.date')}</th>
                <th scope="col" className="num">
                  {t('analytics.views')}
                </th>
                <th scope="col" className="num">
                  {t('analytics.enquiries')}
                </th>
                <th scope="col" className="num">
                  {t('analytics.bookings')}
                </th>
              </tr>
            </thead>
            <tbody>
              {busy.map((d) => (
                <tr key={d.day}>
                  <td>{formatDay(d.day)}</td>
                  <td className="num">{d.views}</td>
                  <td className="num">{d.enquiries}</td>
                  <td className="num">{d.bookings}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {busy.length < data.daily.length && <p className="tiny muted">{t('analytics.quietDays', { count: data.daily.length - busy.length })}</p>}
    </section>
  );
}
