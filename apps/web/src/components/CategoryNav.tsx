'use client';

// The service strip above every search card. It is the navigation between the per-service pages,
// so the cell for the page being read is marked `aria-current` rather than merely coloured.
//
// Every cell comes from the categories an admin has published — there is no list of services in
// this file, and no page branches on a slug.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category } from '@eventseva/app-shared';
import { CategoryIcon } from '@/components/CategoryIcon';

/** `active` is a category's slug, or `'all'` on the every-service pages. */
export function CategoryNav({ categories, active }: { categories: Category[]; active?: string }) {
  const { t } = useTranslation();
  if (categories.length === 0) return null;

  return (
    <nav className="sx-nav" aria-label={t('home.services')}>
      <Link className="sx-nav-cell" href="/search" aria-current={active === 'all' ? 'page' : undefined}>
        <span className="sx-nav-icon">
          <CategoryIcon icon="other" />
        </span>
        {t('web.services.all')}
      </Link>
      {categories.map((c) => (
        <Link
          key={c.id}
          className="sx-nav-cell"
          href={`/services/${encodeURIComponent(c.slug)}`}
          aria-current={c.slug === active ? 'page' : undefined}
        >
          <span className="sx-nav-icon">
            <CategoryIcon icon={c.icon} />
          </span>
          {c.name}
        </Link>
      ))}
    </nav>
  );
}
