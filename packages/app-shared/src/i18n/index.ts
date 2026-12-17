// All the text, in English and Hindi, kept here so the same words reach every front end.
//
// Two bundles, because the two audiences share almost no screens:
//   • customer — the customer app and the website (`web.*` is website-only);
//   • partner  — the Partner app and the vendor dashboard (`web.*` is dashboard-only).
// Both were moved here from the apps that used to own them, which now import them back.
//
// Only the resources live here: each front end initialises i18next itself (the apps with
// react-i18next and their own language stores, the website with its own provider).
import en from './en.json';
import hi from './hi.json';
import partnerEn from './partner-en.json';
import partnerHi from './partner-hi.json';

export const translations = { en, hi } as const;
export const partnerTranslations = { en: partnerEn, hi: partnerHi } as const;

/** The shape i18next's `init({ resources })` wants, for a customer-facing front end. */
export const resources = { en: { translation: en }, hi: { translation: hi } } as const;

/** The same, for a vendor-facing one. */
export const partnerResources = { en: { translation: partnerEn }, hi: { translation: partnerHi } } as const;

export type TranslationTree = typeof en;
export type PartnerTranslationTree = typeof partnerEn;
