'use client';

// Every service EventSeva lists, each linking to its own page. One page per service is what makes
// a service shareable and findable; this is the index of them.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category } from '@eventseva/app-shared';
import { CategoryIcon } from '@/components/CategoryIcon';
import { EmptyState } from '@/components/States';

export function ServicesView({ categories, failed }: { categories: Category[]; failed: boolean }) {
  const { t } = useTranslation();

  return (
    <div className="page stack">
      <div className="stack" style={{ gap: '0.25rem' }}>
        <h1>{t('web.services.indexTitle')}</h1>
        <p className="small muted">{t('web.services.indexLead')}</p>
      </div>

      {failed ? (
        <p className="notice notice-error" role="alert">
          {t('web.oops.loadFailed')}
        </p>
      ) : categories.length === 0 ? (
        <EmptyState icon="✨" title={t('web.home.noCategories')} body={t('web.services.indexLead')} />
      ) : (
        <div className="grid">
          {categories.map((c) => (
            <article key={c.id} className="card stack">
              <span className="sx-nav-icon">
                <CategoryIcon icon={c.icon} />
              </span>
              <h2>
                <Link href={`/services/${encodeURIComponent(c.slug)}`}>{c.name}</Link>
              </h2>
              <Link className="small" href={`/services/${encodeURIComponent(c.slug)}/search`}>
                {t('web.services.seeAll', { name: c.name })}
              </Link>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
