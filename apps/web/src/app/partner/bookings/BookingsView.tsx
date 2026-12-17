'use client';

// A vendor's bookings, in the four lists the Partner app uses — and grouped by the same shared
// function (`groupBookings`), so "New" means the same thing in both. A request whose 24 hours are
// up has already been lost even if the server's sweep has not marked it yet, and that is exactly
// what the shared grouping accounts for.
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { SEGMENTS, formatDay, groupBookings, remaining, rupees, type Booking, type Segment } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

const isSegment = (v: string | null): v is Segment => !!v && (SEGMENTS as string[]).includes(v);

/** How long is left to answer or to be paid, in red when it is nearly gone. */
function Deadline({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const left = remaining(booking.status === 'requested' ? booking.respondBy : booking.payBy);
  if (!left) return null;
  const text = left.hours ? `${left.hours}h ${left.minutes}m` : `${left.minutes}m`;
  return (
    <span className="small" style={left.urgent ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
      {booking.status === 'requested' ? t('requests.answerWithin', { time: text }) : t('requests.waitingPaymentTitle')}
      {booking.status !== 'requested' ? ` · ${text}` : ''}
    </span>
  );
}

export function BookingsView() {
  const { t } = useTranslation();
  const params = useSearchParams();
  const show: Segment = isSegment(params.get('show')) ? (params.get('show') as Segment) : 'new';

  const { data, error, loading } = usePartner<{ items: Booking[] }>('/v1/partner/bookings');
  const groups = groupBookings(data?.items ?? []);
  const list = groups[show];

  return (
    <div className="page stack">
      <h1>{t('requests.title')}</h1>

      <nav className="chips" aria-label={t('requests.title')}>
        {SEGMENTS.map((s) => (
          <Link key={s} className={`chip${s === show ? ' selected' : ''}`} href={`/partner/bookings?show=${s}`} aria-current={s === show ? 'page' : undefined}>
            {t(`requests.segments.${s}` as 'requests.segments.new')}
            {groups[s].length > 0 ? ` (${groups[s].length})` : ''}
          </Link>
        ))}
      </nav>

      {loading && <RowsSkeleton count={4} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      {!loading && list.length === 0 && (
        <EmptyState
          icon={show === 'new' ? '📥' : '📋'}
          title={t(`requests.empty.${show}.title` as 'requests.empty.new.title')}
          body={t(`requests.empty.${show}.body` as 'requests.empty.new.body')}
        />
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {list.map((b) => (
          <li key={b.id} className="card stack">
            <div className="spread">
              <div className="grow stack" style={{ gap: '0.25rem' }}>
                <strong>
                  <Link href={`/partner/bookings/${b.id}`}>{b.item.title}</Link>
                </strong>
                <span className="small muted">
                  {b.event.title} · {formatDay(b.day)} · {t(`slot.${b.slot}` as 'slot.full')}
                </span>
                <Deadline booking={b} />
              </div>
              <div className="stack" style={{ alignItems: 'flex-end', gap: '0.25rem' }}>
                <span className="badge badge-neutral">{t(`bookingStatus.${b.status}` as 'bookingStatus.requested')}</span>
                <span className="price small">{rupees(b.amountPaise)}</span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
