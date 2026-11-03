'use client';

// The customer's notifications. The feed is the shared component; what this side decides is where
// each one leads — a booking, a chat, a vendor's page — mirroring the customer app's own rule.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { AppNotification } from '@eventseva/app-shared';
import { NotificationFeed, type NotificationSide } from '@/components/Notifications';
import { api } from '@/lib/api';
import { useLoggedIn } from '@/lib/use-user';

const side: NotificationSide = {
  client: api,
  target: (n: AppNotification) => {
    if (typeof n.data.bookingId === 'string') return `/account/bookings/${n.data.bookingId}`;
    if (typeof n.data.conversationId === 'string') return `/account/messages/${n.data.conversationId}`;
    if (typeof n.data.vendorId === 'string') return `/vendors/${n.data.vendorId}`;
    return null;
  },
};

export function NotificationsView() {
  const { t } = useTranslation();
  const loggedIn = useLoggedIn();

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack" style={{ maxWidth: '26rem' }}>
          <h1>{t('notifications.title')}</h1>
          <Link className="btn" href="/login?next=%2Faccount%2Fnotifications">
            {t('web.nav.login')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <h1>{t('notifications.title')}</h1>
      <NotificationFeed side={side} />
    </div>
  );
}
