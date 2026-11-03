'use client';

// The vendor's chats with customers. Same component as the customer site uses — the API routes are
// the same ones, and the server knows which side you are from the token the /papi proxy attaches.
// What differs is whose name is on the row, and that a booking update is worded for a vendor.
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Language } from '@eventseva/core';
import { ConversationList, type ChatSide } from '@/components/Chat';
import { bookingEventText } from '@/lib/booking-events';
import { partnerApi } from '@/lib/partner-api';

export const vendorSide = (t: TFunction, lang: Language): ChatSide => ({
  client: partnerApi,
  href: (id) => `/partner/messages/${id}`,
  nameOf: (c) => c.customerName,
  eventText: (m) => bookingEventText(t, m.data, lang),
});

export function MessagesView() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'hi' ? 'hi' : 'en') as Language;
  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <h1>{t('chat.title')}</h1>
      <ConversationList side={vendorSide(t, lang)} />
    </div>
  );
}
