'use client';

// Everything this customer has booked, newest first. The same rows the app's "Bookings" tab shows,
// from the same `GET /v1/bookings` — there is no second list anywhere.
import Link from 'next/link';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText, formatDateTime, formatDay, rupees, type Booking } from '@eventseva/app-shared';
import { BookingStatusBadge } from '@/components/BookingStatusBadge';
import { api } from '@/lib/api';
import { useLoggedIn } from '@/lib/use-user';

export function BookingsView() {
  const { t } = useTranslation();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loggedIn = useLoggedIn();

  useEffect(() => {
    if (!loggedIn) return;
    let live = true;
    void (async () => {
      try {
        const list = await api.get<{ items: Booking[] }>('/v1/bookings');
        if (live) setBookings(list.items);
      } catch (e) {
        if (live) setError(errorText(t, e));
      }
    })();
    return () => {
      live = false;
    };
  }, [loggedIn, t]);

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{t('web.account.bookings')}</h1>
          <Link className="btn" href="/login?next=%2Faccount%2Fbookings">
            {t('web.nav.login')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page stack">
      <h1>{t('web.account.bookings')}</h1>

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {/* Shaped like the rows it replaces, so nothing moves when they arrive (UX.md §5). */}
      {bookings === null && !error && <RowsSkeleton count={3} />}
      {bookings?.length === 0 && (
        <EmptyState
          icon="📅"
          title={t('web.account.noBookings')}
          body={t('web.account.noBookingsBody')}
          actions={
            <Link className="btn" href="/search">
              {t('cart.browse')}
            </Link>
          }
        />
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {bookings?.map((b) => (
          <li key={b.id} className="card spread">
            <div className="grow stack" style={{ gap: '0.25rem' }}>
              <strong>
                <Link href={`/account/bookings/${b.id}`}>{b.item.title}</Link>
              </strong>
              <span className="small muted">{b.vendor.businessName}</span>
              <span className="small">{b.startsAt ? formatDateTime(b.startsAt) : formatDay(b.day)}</span>
            </div>
            <div className="stack" style={{ alignItems: 'flex-end', gap: '0.25rem' }}>
              <BookingStatusBadge status={b.status} />
              <span className="price small">{rupees(b.amountPaise)}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
