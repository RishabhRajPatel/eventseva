'use client';

// The foot of every page: the brand, four columns of links, a strip of what the site actually
// guarantees, and the legal line.
//
// Every link here goes somewhere that exists. The privacy policy and the account-deletion page are
// served by the admin app (they are the links the Play Console points at), so those two are
// absolute URLs; everything else is a route in this app.
//
// The strip says only things that are true of EventSeva today — a vendor really is reviewed before
// customers see them, the price really is the vendor's own, the refund policy really is written
// down on the help page. Nothing about payments is claimed there, because that integration is not
// live yet (docs/reports/GO_NO_GO.md).
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { supportEmail } from '@/lib/api';

const PANEL_URL = (process.env.NEXT_PUBLIC_PANEL_URL ?? '').replace(/\/$/, '');

/**
 * Social accounts, each shown only when its URL is configured.
 *
 * EventSeva has none of these set up yet. Rather than linking to a handle that does not exist —
 * or quietly dropping the column — the list is built from the environment, so the day an account
 * is opened it appears by setting one variable, and until then nothing is promised.
 *
 * `process.env.NEXT_PUBLIC_*` must be read as whole literals: Next replaces them at build time and
 * cannot see through a computed key.
 */
/**
 * A configured value is not automatically a usable one: a half-filled `.env` leaves behind things
 * like `example.invalid` or a bare handle, and either would ship as a link that goes nowhere.
 * Only an http(s) URL on a real host counts.
 */
function usable(url: string | undefined): url is string {
  if (!url?.trim()) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    // Reserved names that can never resolve (RFC 2606/6761), and the obvious stand-ins.
    return !/(^|\.)(invalid|example|test|localhost)(\.|$)/i.test(hostname);
  } catch {
    return false;
  }
}

const SOCIAL: Array<{ label: string; glyph: string; url?: string }> = [
  { label: 'Instagram', glyph: '◉', url: process.env.NEXT_PUBLIC_SOCIAL_INSTAGRAM },
  { label: 'Facebook', glyph: 'f', url: process.env.NEXT_PUBLIC_SOCIAL_FACEBOOK },
  { label: 'YouTube', glyph: '▶', url: process.env.NEXT_PUBLIC_SOCIAL_YOUTUBE },
  { label: 'WhatsApp', glyph: '✆', url: process.env.NEXT_PUBLIC_SOCIAL_WHATSAPP },
];

function Column({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <nav className="footer-col" aria-label={heading}>
      <h2 className="footer-heading">{heading}</h2>
      {children}
    </nav>
  );
}

export function SiteFooter({ year }: { year: number }) {
  const { t } = useTranslation();

  const badges = [
    ['✔️', t('web.footer.badgeVerified')],
    ['₹', t('web.footer.badgePrices')],
    ['↩️', t('web.footer.badgeRefund')],
    ['अ', t('web.footer.badgeLanguages')],
  ] as const;

  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="footer-top">
          <div className="footer-brand">
            <span className="wordmark">EventSeva</span>
            <p className="small muted">{t('web.footer.tagline')}</p>
            <p className="small muted footer-about">{t('web.footer.about')}</p>
          </div>

          <Column heading={t('web.footer.exploreHeading')}>
            <Link href="/search">{t('web.nav.search')}</Link>
            <Link href="/services">{t('web.footer.services')}</Link>
            <Link href="/packages">{t('web.nav.packages')}</Link>
          </Column>

          <Column heading={t('web.footer.accountHeading')}>
            <Link href="/account/bookings">{t('web.footer.myBookings')}</Link>
            <Link href="/account/messages">{t('web.footer.messages')}</Link>
            <Link href="/cart">{t('web.footer.cart')}</Link>
          </Column>

          <Column heading={t('web.footer.vendorsHeading')}>
            <Link href="/partner/login">{t('web.footer.vendorDashboard')}</Link>
            <Link href="/partner/login">{t('web.footer.listBusiness')}</Link>
          </Column>

          {SOCIAL.some((s) => usable(s.url)) && (
            <Column heading={t('web.footer.socialHeading')}>
              {SOCIAL.filter((s) => usable(s.url)).map((s) => (
                <a key={s.label} href={s.url} target="_blank" rel="noopener noreferrer me" className="footer-social">
                  <span className="footer-social-icon" aria-hidden="true">
                    {s.glyph}
                  </span>
                  {s.label}
                </a>
              ))}
            </Column>
          )}

          <Column heading={t('web.footer.supportHeading')}>
            <Link href="/help">{t('web.footer.support')}</Link>
            <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
            <a href={`${PANEL_URL}/privacy`}>{t('web.footer.privacy')}</a>
            <a href={`${PANEL_URL}/account-deletion`}>{t('web.footer.deletion')}</a>
          </Column>
        </div>

        <ul className="footer-badges">
          {badges.map(([glyph, label]) => (
            <li key={label}>
              <span className="footer-badge-icon" aria-hidden="true">
                {glyph}
              </span>
              {label}
            </li>
          ))}
        </ul>

        <div className="footer-bottom">
          <span>{t('web.footer.rights', { year })}</span>
          <nav aria-label={t('web.footer.supportHeading')}>
            <a href={`${PANEL_URL}/privacy`}>{t('web.footer.privacy')}</a>
            <Link href="/help">{t('web.footer.support')}</Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}
