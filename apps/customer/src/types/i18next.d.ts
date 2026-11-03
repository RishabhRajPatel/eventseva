// Typed translation keys: a t('…') call with a key missing from en.json fails the type check.
// The text lives in @eventseva/app-shared, shared with the website.
import 'i18next';
import type { TranslationTree } from '@eventseva/app-shared/src/i18n';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: TranslationTree };
    returnNull: false;
  }
}
