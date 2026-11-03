'use client';

// Everything the pages need around them in the browser: the language, and the cart's storage.
// There is no data-fetching provider — pages call `api` directly and keep their own state, the way
// the admin panel does.
import { useEffect, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import type { Language } from '@eventseva/core';
import { setApiLanguage } from '@/lib/api';
import { attachCartStorage } from '@/lib/cart';
import { createI18n } from '@/i18n';

export function Providers({ lang, children }: { lang: Language; children: React.ReactNode }) {
  // Made once, with the language the server already rendered in, so the first client render matches.
  const [i18n] = useState(() => createI18n(lang));

  // The API sends Accept-Language, so category names and similar text come back translated.
  setApiLanguage(lang);

  useEffect(() => {
    attachCartStorage();
  }, []);

  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
}
