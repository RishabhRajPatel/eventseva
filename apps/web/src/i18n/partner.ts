// The dashboard's text. It is the Partner app's bundle (@eventseva/app-shared/src/i18n), so a
// status, a unit or an error reads the same on a vendor's phone as in their browser; `web.*` is
// the handful of strings only the dashboard has.
//
// A separate i18next instance from the customer site's: the two have different words for the same
// things ("your booking" against "this request"), and mixing them would mean one of the two reads
// as if it were written for the other.
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { partnerTranslations, translations } from '@eventseva/app-shared/src/i18n';
import { DEFAULT_LANGUAGE, type Language } from '@eventseva/core';
import { withErrorCodes } from './merge-errors';

// Why the merge: see merge-errors.ts.
const resources = {
  en: { translation: withErrorCodes(partnerTranslations.en, translations.en) },
  hi: { translation: withErrorCodes(partnerTranslations.hi, translations.hi) },
} as const;

export function createPartnerI18n(lng: Language) {
  const instance = i18n.createInstance();
  void instance.use(initReactI18next).init({
    resources,
    lng,
    fallbackLng: DEFAULT_LANGUAGE,
    initAsync: false,
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  return instance;
}
