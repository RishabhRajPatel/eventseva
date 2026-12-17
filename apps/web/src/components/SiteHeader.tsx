'use client';

// The bar at the top of every page. On a phone the labels drop away and the icons carry the
// meaning, so the row still fits; the labels stay in the accessible name either way.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Language } from '@eventseva/core';
import { logout } from '@/lib/api';
import { useCart } from '@/lib/cart';
import { useHydrated, useUser } from '@/lib/use-user';
import type { PublicUser } from '@/lib/user-cookie';
import { rememberLanguage } from '@/i18n';

function CartLink({ count, label }: { count: number; label: string }) {
  return (
    <Link href="/cart" aria-label={count ? `${label} (${count})` : label}>
      <span aria-hidden="true">🛒</span>
      <span className="label">{label}</span>
      {count > 0 && (
        <span className="badge badge-neutral" aria-hidden="true">
          {count}
        </span>
      )}
    </Link>
  );
}

export function SiteHeader({ lang, user: initialUser }: { lang: Language; user: PublicUser | null }) {
  const { t, i18n } = useTranslation();
  const { items } = useCart();
  // The server rendered whoever the cookie named; once the browser takes over, the cookie is read
  // there instead, so a logout in another tab shows here as soon as this one re-renders.
  const live = useUser();
  const user = useHydrated() ? live : initialUser;

  const other: Language = lang === 'hi' ? 'en' : 'hi';
  const switchLanguage = () => {
    rememberLanguage(other);
    void i18n.changeLanguage(other);
    // A full reload, so the pages the server rendered come back in the new language too.
    window.location.reload();
  };

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="wordmark">
          EventSeva
        </Link>
        <nav className="site-nav" aria-label={t('web.nav.home')}>
          <Link href="/search">
            <span aria-hidden="true">🔍</span>
            <span className="label">{t('web.nav.search')}</span>
          </Link>
          <Link href="/packages">
            <span aria-hidden="true">🎁</span>
            <span className="label">{t('web.nav.packages')}</span>
          </Link>
          <CartLink count={items.length} label={t('web.nav.cart')} />
          {user ? (
            <>
              <Link href="/account/bookings">
                <span aria-hidden="true">📋</span>
                <span className="label">{t('web.nav.bookings')}</span>
              </Link>
              <Link href="/account">
                <span aria-hidden="true">👤</span>
                <span className="label">{t('web.nav.account')}</span>
              </Link>
              {/* Both of these are words rather than icons, and both are on the account page.
                  On a phone they come off the bar so that search and the cart stay in view. */}
              <button type="button" className="nav-extra" onClick={() => void logout()}>
                {t('web.nav.logout')}
              </button>
            </>
          ) : (
            <Link href="/login">
              <span aria-hidden="true">🔑</span>
              <span className="label">{t('web.nav.login')}</span>
            </Link>
          )}
          <button type="button" className="nav-extra" onClick={switchLanguage} lang={other}>
            {other === 'hi' ? 'हिन्दी' : 'English'}
          </button>
        </nav>
      </div>
    </header>
  );
}
