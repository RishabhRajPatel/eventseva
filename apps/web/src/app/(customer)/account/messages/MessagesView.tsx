'use client';

// The customer's chats with vendors. The list and the thread are the shared component; what is
// particular to this side is only that the other person is the vendor, and that a booking update
// is worded for a customer.
import Link from 'next/link';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Language } from '@eventseva/core';
import { ConversationList, type ChatSide } from '@/components/Chat';
import { api } from '@/lib/api';
import { bookingEventText } from '@/lib/booking-events';
import { useLoggedIn } from '@/lib/use-user';

export const customerSide = (t: TFunction, lang: Language): ChatSide => ({
  client: api,
  href: (id) => `/account/messages/${id}`,
  nameOf: (c) => c.vendorName,
  eventText: (m) => bookingEventText(t, m.data, lang),
});

export function MessagesView() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'hi' ? 'hi' : 'en') as Language;
  const loggedIn = useLoggedIn();

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack" style={{ maxWidth: '26rem' }}>
          <h1>{t('chat.title')}</h1>
          <Link className="btn" href="/login?next=%2Faccount%2Fmessages">
            {t('web.nav.login')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <h1>{t('chat.title')}</h1>
      <ConversationList side={customerSide(t, lang)} />
    </div>
  );
}
