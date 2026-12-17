// The website's text. The words themselves are the ones the app uses (@eventseva/app-shared/src/i18n),
// so a status, a unit or an event type reads the same in a browser as on a phone; the `web.*` group
// holds what only the site has (navigation, the home page, the footer).
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { resources } from '@eventseva/app-shared/src/i18n';
import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from '@eventseva/core';

export const LANGUAGE_COOKIE = 'es_lang';

export const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);

/** Reads the cookie value, falling back to English. */
export const languageFrom = (value: string | undefined | null): Language => (isLanguage(value) ? value : DEFAULT_LANGUAGE);

/**
 * One instance per browser tab (and one per request on the server). `lng` is set from the cookie
 * before the first render, so the server's HTML and the browser's first render say the same thing —
 * React would otherwise complain, and the page would flash English before switching.
 */
export function createI18n(lng: Language) {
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

/** Remembers the choice for a year. Not httpOnly: the language is not a secret and the page reads it. */
export function rememberLanguage(lang: Language) {
  if (typeof document === 'undefined') return;
  document.cookie = `${LANGUAGE_COOKIE}=${lang}; Max-Age=${365 * 24 * 3600}; Path=/; SameSite=Lax`;
}
