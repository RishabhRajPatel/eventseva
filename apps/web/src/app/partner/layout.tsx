// The dashboard's own shell. It replaces the customer header rather than sitting inside it: a
// vendor working here is not shopping, and the two sessions are separate (see
// src/lib/server/tokens.ts). The indigo header is the Partner app's colour, so the two feel like
// one product.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { PartnerShell } from './PartnerShell';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { readUserCookie } from '@/lib/server/tokens';

export const metadata: Metadata = {
  title: { default: 'Vendor dashboard', template: '%s · EventSeva vendors' },
  // A vendor's own pages are for them, not for search engines.
  robots: { index: false, follow: false },
};

export default async function PartnerLayout({ children }: LayoutProps<'/partner'>) {
  const jar = await cookies();
  const lang = languageFrom(jar.get(LANGUAGE_COOKIE)?.value);
  const vendor = readUserCookie(jar, 'partner');
  return (
    <PartnerShell lang={lang} vendor={vendor}>
      {children}
    </PartnerShell>
  );
}
