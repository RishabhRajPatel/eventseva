'use client';

// Today, for a vendor: what needs answering, what is owed, what is coming. It is
// `GET /v1/partner/dashboard` — the same one answer the Partner app's home screen draws, so the
// two never disagree about how many requests are waiting.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { EmptyState, GridSkeleton } from '@/components/States';
import { formatDay, rupees, type PartnerDashboard } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

/** A number worth acting on, with where to go and act on it. */
function Tile({ label, value, href, tone }: { label: string; value: string; href?: string; tone?: 'warning' | 'success' }) {
  const body = (
    <>
      <span className="small muted">{label}</span>
      <strong style={{ fontSize: '1.5rem' }} className={tone === 'warning' ? '' : 'price'}>
        {value}
      </strong>
    </>
  );
  return href ? (
    <Link className="card stack" href={href} style={{ textDecoration: 'none', gap: '0.25rem' }}>
      {body}
    </Link>
  ) : (
    <div className="card stack" style={{ gap: '0.25rem' }}>
      {body}
    </div>
  );
}

export function DashboardView() {
  const { t } = useTranslation();
  const { data, error, loading } = usePartner<PartnerDashboard>('/v1/partner/dashboard');

  if (loading)
    return (
      <div className="page">
        <GridSkeleton count={4} label={t('tabs.home')} />
      </div>
    );
  if (error) {
    return (
      <div className="page">
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="page stack" style={{ gap: '1.5rem' }}>
      <h1>{t('tabs.home')}</h1>

      {data.overdueReturns > 0 && (
        <p className="notice notice-warning spread">
          <span>{t('home.overdueTitle', { count: data.overdueReturns })}</span>
          <Link className="btn btn-small" href="/partner/bookings">
            {t('home.overdueCta')}
          </Link>
        </p>
      )}

      <div className="grid">
        <Tile label={t('home.newRequests')} value={String(data.newRequests)} href="/partner/bookings?show=new" tone="warning" />
        <Tile label={t('home.awaitingPayment')} value={String(data.awaitingPayment)} href="/partner/bookings?show=awaitingPayment" />
        <Tile label={t('home.monthBookings')} value={String(data.monthBookings)} href="/partner/bookings" />
        <Tile label={t('home.thisMonth')} value={rupees(data.monthEarningsPaise)} href="/partner/earnings" />
        <Tile label={t('home.pendingPayout')} value={rupees(data.pendingPayoutPaise)} href="/partner/earnings" />
        <Tile label={t('home.rating')} value={data.ratingCount ? `★ ${data.ratingAvg.toFixed(1)}` : '—'} href="/partner/reviews" />
      </div>

      <section className="stack" aria-labelledby="upcoming-heading">
        <h2 id="upcoming-heading">{t('home.upcoming')}</h2>
        {data.upcoming.length === 0 ? (
          <EmptyState icon="📅" compact title={t('home.noUpcoming')} />
        ) : (
          <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {data.upcoming.map((b) => (
              <li key={b.id} className="card spread">
                <div className="grow stack" style={{ gap: '0.25rem' }}>
                  <strong>
                    <Link href={`/partner/bookings/${b.id}`}>{b.itemTitle}</Link>
                  </strong>
                  <span className="small muted">{b.eventTitle}</span>
                </div>
                <span className="small">
                  {formatDay(b.day)} · {t(`slot.${b.slot}` as 'slot.full')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
