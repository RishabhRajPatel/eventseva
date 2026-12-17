// App text in English (default) and Hindi. Hindi is chosen only from Profile → Language.
// The text itself lives in @eventseva/app-shared/src/i18n, shared with the website.
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Language } from '@eventseva/app-shared';
import { resources } from '@eventseva/app-shared/src/i18n';

export { resources };

i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  initAsync: false,
  interpolation: { escapeValue: false },
  returnNull: false,
});

export const currentLanguage = (): Language => (i18n.language === 'hi' ? 'hi' : 'en');

export async function setLanguage(lang: Language) {
  if (i18n.language !== lang) await i18n.changeLanguage(lang);
}

export default i18n;
