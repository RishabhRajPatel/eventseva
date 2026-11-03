// A booking update in the chat (`kind: 'booking'`), drawn from the event's data rather than from
// text the server wrote. Both halves of the site use this, and each gets its own words: the
// customer's i18next instance says "your booking", the dashboard's says "this request", and both
// look up the same `chatEvents.*` keys.
//
// The same function exists in each app (apps/*/src/lib/bookingEvents.ts). It is not shared through
// @eventseva/app-shared because that package has no i18next dependency and the apps type their
// translation keys strictly, which a shared signature cannot satisfy for both.
import type { TFunction } from 'i18next';
import { formatDay, type BookingEventData } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';

export function bookingEventText(t: TFunction, d: BookingEventData | null, lang: Language): string {
  if (!d) return '';
  switch (d.event) {
    case 'requested':
      return d.item && d.day ? t('chatEvents.requested', { item: d.item, day: formatDay(d.day, lang) }) : t('chatEvents.requestedShort');
    case 'expired':
      return t(d.why === 'not_paid' ? 'chatEvents.expired_not_paid' : 'chatEvents.expired_no_reply');
    case 'on_the_way':
      return d.minutes ? t('chatEvents.on_the_way_eta', { min: d.minutes }) : t('chatEvents.on_the_way');
    default:
      return t(`chatEvents.${d.event}`);
  }
}
