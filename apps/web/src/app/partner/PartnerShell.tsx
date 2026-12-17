'use client';

// The frame around every dashboard page: its own i18next instance (the Partner app's words), its
// own header, and the one check every page would otherwise repeat — is this vendor logged in, and
// is their business live enough to use this page?
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { RowsSkeleton } from '@/components/States';
import { resourceKinds, type ServiceSetup } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { OfflineBanner } from '@/components/OfflineBanner';
import { createPartnerI18n } from '@/i18n/partner';
import { partnerLogout, setPartnerLanguage } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useHydrated, useVendorUser } from '@/lib/use-user';
import type { PublicUser } from '@/lib/user-cookie';

/** Where the nav goes. `exact` so "Dashboard" is not lit up on every page under /partner. */
const LINKS = [
  { href: '/partner', key: 'web.nav.dashboard', exact: true },
  { href: '/partner/bookings', key: 'web.nav.bookings' },
  { href: '/partner/messages', key: 'web.nav.messages' },
  { href: '/partner/notifications', key: 'notifications.title' },
  { href: '/partner/services', key: 'web.nav.services' },
  { href: '/partner/calendar', key: 'web.nav.calendar' },
  { href: '/partner/inventory', key: 'web.nav.inventory' },
  { href: '/partner/earnings', key: 'web.nav.earnings' },
  { href: '/partner/analytics', key: 'web.nav.analytics' },
  { href: '/partner/photos', key: 'web.nav.photos' },
  { href: '/partner/business', key: 'web.nav.business' },
] as const;

function Header({ vendor }: { vendor: PublicUser | null }) {
  const { t } = useTranslation();
  const path = usePathname();
  const active = (href: string, exact?: boolean) => (exact ? path === href : path.startsWith(href));

  // Cars, halls and artists are not something every vendor has: a DJ books their own team and the
  // page would have nothing on it. The category decides, so the nav asks the server rather than
  // guessing — and not at all until there is a business to ask about.
  const setup = usePartner<ServiceSetup>(vendor?.vendor ? '/v1/partner/service-setup' : null);
  const links = setup.data && resourceKinds(setup.data).length
    ? [...LINKS.slice(0, -1), { href: '/partner/resources', key: 'web.nav.resources' as const }, LINKS[LINKS.length - 1]]
    : LINKS;

  return (
    <header className="site-header partner-header">
      <div className="site-header-inner">
        <Link href="/partner" className="wordmark">
          EventSeva <span className="tiny">{t('web.shell.title')}</span>
        </Link>
        {vendor && (
          <nav className="site-nav partner-nav" aria-label={t('web.nav.menu')}>
            {links.map((l) => (
              <Link key={l.href} href={l.href} aria-current={active(l.href, 'exact' in l ? l.exact : false) ? 'page' : undefined}>
                {t(l.key as 'web.nav.dashboard')}
              </Link>
            ))}
            <button type="button" onClick={() => void partnerLogout()}>
              {t('web.nav.logout')}
            </button>
          </nav>
        )}
      </div>
    </header>
  );
}

/** The business's state, when it is something the vendor has to act on. */
function StatusBanner({ vendor }: { vendor: PublicUser }) {
  const { t } = useTranslation();
  const status = vendor.vendor?.status;
  if (!vendor.vendor) {
    return (
      <div className="page" style={{ paddingBottom: 0 }}>
        <p className="notice notice-info spread">
          <span>{t('web.shell.startBusiness')}</span>
          <Link className="btn btn-small" href="/partner/business">
            {t('common.continue')}
          </Link>
        </p>
      </div>
    );
  }
  if (status === 'pending') return <Banner tone="warning" text={t('web.shell.underReview')} />;
  if (status === 'rejected') return <Banner tone="error" text={t('web.shell.rejected')} />;
  if (status === 'on_hold') return <Banner tone="error" text={t('web.shell.onHold')} />;
  return null;
}

const Banner = ({ tone, text }: { tone: 'warning' | 'error'; text: string }) => (
  <div className="page" style={{ paddingBottom: 0 }}>
    <p className={`notice notice-${tone}`}>{text}</p>
  </div>
);

function Inner({ vendor: fromServer, children }: { vendor: PublicUser | null; children: React.ReactNode }) {
  const { t } = useTranslation();
  const path = usePathname();
  const live = useVendorUser();
  const hydrated = useHydrated();
  const vendor = hydrated ? live : fromServer;

  // The login page is the one place inside /partner that works logged out.
  const isLogin = path.startsWith('/partner/login');

  return (
    <>
      <Header vendor={isLogin ? null : vendor} />
      {/* The vendor's own banner: it probes /papi, so being "online" is only claimed once the
          API that this side of the site talks to actually answers. */}
      <OfflineBanner probe="/papi/health" />
      <main id="main" className="partner-main">
        {isLogin || vendor ? (
          <>
            {vendor && !isLogin && <StatusBanner vendor={vendor} />}
            {children}
          </>
        ) : hydrated ? (
          <div className="page">
            <div className="card stack" style={{ maxWidth: '26rem' }}>
              <p>{t('web.shell.notLoggedIn')}</p>
              <Link className="btn" href={`/partner/login?next=${encodeURIComponent(path)}`}>
                {t('web.signIn.heading')}
              </Link>
            </div>
          </div>
        ) : (
          <div className="page">
            <RowsSkeleton count={3} />
          </div>
        )}
      </main>
    </>
  );
}

export function PartnerShell({ lang, vendor, children }: { lang: Language; vendor: PublicUser | null; children: React.ReactNode }) {
  const [i18n] = useState(() => createPartnerI18n(lang));
  setPartnerLanguage(lang);
  return (
    <I18nextProvider i18n={i18n}>
      <Inner vendor={vendor}>{children}</Inner>
    </I18nextProvider>
  );
}
