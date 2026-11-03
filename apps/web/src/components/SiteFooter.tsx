'use client';

// The foot of every page. The privacy policy and the account-deletion page are served by the admin
// app (they are the links the Play Console points at), so they are absolute URLs here.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { supportEmail } from '@/lib/api';

const PANEL_URL = (process.env.NEXT_PUBLIC_PANEL_URL ?? '').replace(/\/$/, '');

export function SiteFooter({ year }: { year: number }) {
  const { t } = useTranslation();
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <strong>EventSeva</strong>
          <p className="small muted">{t('web.footer.tagline')}</p>
        </div>
        <nav aria-label={t('web.footer.support')} className="stack small">
          <Link href="/help">{t('web.footer.support')}</Link>
          <a href={`${PANEL_URL}/privacy`}>{t('web.footer.privacy')}</a>
          <a href={`${PANEL_URL}/account-deletion`}>{t('web.footer.deletion')}</a>
        </nav>
        <div className="stack small">
          <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          <span className="muted">{t('web.footer.rights', { year })}</span>
        </div>
      </div>
    </footer>
  );
}
