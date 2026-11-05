// The shop: everything a customer sees. The header knows who is logged in from the cookie the
// server can read, so the page arrives with their name on it rather than filling in afterwards.
import { cookies } from 'next/headers';
import { Providers } from '@/components/Providers';
import { SiteFooter } from '@/components/SiteFooter';
import { OfflineBanner } from '@/components/OfflineBanner';
import { SiteHeader } from '@/components/SiteHeader';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { readUserCookie } from '@/lib/server/tokens';

export default async function CustomerLayout({ children }: LayoutProps<'/'>) {
  const jar = await cookies();
  const lang = languageFrom(jar.get(LANGUAGE_COOKIE)?.value);
  const user = readUserCookie(jar);

  return (
    <Providers lang={lang}>
      <a className="skip-link" href="#main">
        {lang === 'hi' ? 'मुख्य सामग्री पर जाएँ' : 'Skip to the main content'}
      </a>
      <SiteHeader lang={lang} user={user} />
      <OfflineBanner />
      <main id="main">{children}</main>
      {/* The year is worked out on the server: doing it in the browser would differ from the
          rendered HTML for anyone whose clock sits on the other side of midnight. */}
      <SiteFooter year={new Date().getFullYear()} />
    </Providers>
  );
}
