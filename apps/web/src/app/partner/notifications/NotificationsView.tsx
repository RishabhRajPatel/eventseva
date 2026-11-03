'use client';

// The vendor's notifications. Same feed as the customer site reads — the route is one and the same
// and the server answers with this vendor's rows — differing only in where each one leads.
import { useTranslation } from 'react-i18next';
import type { AppNotification } from '@eventseva/app-shared';
import { NotificationFeed, type NotificationSide } from '@/components/Notifications';
import { partnerApi } from '@/lib/partner-api';

const side: NotificationSide = {
  client: partnerApi,
  target: (n: AppNotification) => {
    if (typeof n.data.bookingId === 'string') return `/partner/bookings/${n.data.bookingId}`;
    if (typeof n.data.conversationId === 'string') return `/partner/messages/${n.data.conversationId}`;
    if (typeof n.data.resourceId === 'string') return '/partner/resources';
    return null;
  },
};

export function NotificationsView() {
  const { t } = useTranslation();
  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <h1>{t('notifications.title')}</h1>
      <NotificationFeed side={side} />
    </div>
  );
}
