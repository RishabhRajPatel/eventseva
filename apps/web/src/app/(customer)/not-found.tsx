'use client';

import Link from 'next/link';
import { useTranslation } from 'react-i18next';

export default function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="page" style={{ maxWidth: '32rem' }}>
      <div className="card stack">
        <h1>{t('web.oops.notFound')}</h1>
        <p className="muted">{t('web.oops.notFoundBody')}</p>
        <div className="row">
          <Link className="btn" href="/">
            {t('web.oops.home')}
          </Link>
          <Link className="btn btn-secondary" href="/search">
            {t('web.nav.search')}
          </Link>
        </div>
      </div>
    </div>
  );
}
