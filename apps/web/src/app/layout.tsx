// The outermost shell: the document, the fonts and the language. Everything else belongs to one of
// the two sides — `(customer)/layout.tsx` draws the shop's header and footer, `partner/layout.tsx`
// the vendor dashboard's — because they are different products for different people, with
// different sessions.
import type { Metadata } from 'next';
import { Lato, Playfair_Display } from 'next/font/google';
import { cookies } from 'next/headers';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import './globals.css';

const lato = Lato({ variable: '--font-body', subsets: ['latin'], weight: ['400', '700'] });
const playfair = Playfair_Display({ variable: '--font-display', subsets: ['latin'], weight: ['600', '700'] });

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3002';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: 'EventSeva — event services in Prayagraj', template: '%s · EventSeva' },
  description: 'Book halls, DJs, cooks, photographers, tents and wedding cars in Prayagraj. Real prices, real dates, one booking.',
  openGraph: { siteName: 'EventSeva', type: 'website' },
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  // Read here, so the HTML that arrives is already in the right language and `<html lang>` is
  // right for screen readers on both sides of the site.
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  return (
    <html lang={lang} className={`${lato.variable} ${playfair.variable}`}>
      <body>{children}</body>
    </html>
  );
}
