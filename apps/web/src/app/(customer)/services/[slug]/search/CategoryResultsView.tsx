'use client';

// One service's results. It is its own page rather than a filtered list: the service is in the
// path, so the heading, the title and the URL all name it, and a customer can send someone "the
// photographers" rather than "the search page, now pick photographers".
//
// The layout is the one a results page wants: what narrows the list down the left, how it is
// ordered across the top, and the vendors themselves in one wide column where they can be compared
// line against line.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category, VendorCard as Card, VendorFacets } from '@eventseva/app-shared';
import { ActiveFilters } from '@/components/search/ActiveFilters';
import { FilterSidebar } from '@/components/search/FilterSidebar';
import { ResultsBar } from '@/components/search/ResultsBar';
import { SortStrip } from '@/components/search/SortStrip';
import { VendorRow } from '@/components/search/VendorRow';
import { EmptyState } from '@/components/States';
import { activeFilters, filterHref, NO_FILTERS, type VendorFilters } from '@/lib/vendor-query';

interface Props {
  categories: Category[];
  category: Category;
  vendors: Card[];
  facets: VendorFacets | null;
  hasMore: boolean;
  failed: boolean;
  filters: VendorFilters;
}

export function CategoryResultsView({ categories, category, vendors, facets, hasMore, failed, filters }: Props) {
  const { t } = useTranslation();
  const name = category.name;
  const base = `/services/${encodeURIComponent(category.slug)}/search`;
  const narrowed = activeFilters(filters) > 0;

  return (
    <div className="results">
      <ResultsBar categories={categories} category={category} q={filters.q} />

      <div className="page">
        <div className="results-row">
        <FilterSidebar base={base} filters={filters} facets={facets} services={{ categories, active: category.slug }} />

        <div className="results-column">
          {/* Where this page sits, over its heading. The service page above it is where the search
              was made, so it is the one link a customer is most likely to want back. */}
          <nav className="crumbs" aria-label={t('web.services.crumbs')}>
            <Link href="/">{t('web.nav.home')}</Link>
            <span aria-hidden="true">›</span>
            <Link href="/services">{t('web.services.crumb')}</Link>
            <span aria-hidden="true">›</span>
            <span aria-current="page">{name}</span>
          </nav>

          <div className="spread">
            <h1>{filters.q ? t('web.services.resultsFor', { name, q: filters.q }) : t('web.services.heading', { name })}</h1>
            {/* The total the filters really match, counted by the database — not the number of
                cards that happen to be on this page. */}
            {facets && <p className="small muted">{t('search.count', { count: facets.total })}</p>}
          </div>

          <ActiveFilters base={base} filters={filters} />
          <SortStrip base={base} filters={filters} />

          {failed ? (
            <p className="notice notice-error" role="alert">
              {t('web.oops.loadFailed')}
            </p>
          ) : vendors.length === 0 ? (
            <EmptyState
              icon="🔍"
              title={t('web.services.emptyTitle', { name })}
              body={t('web.services.emptyBody')}
              actions={
                narrowed ? (
                  <Link className="btn" href={filterHref(base, NO_FILTERS)}>
                    {t('search.clearFilters')}
                  </Link>
                ) : (
                  <Link className="btn" href="/search">
                    {t('web.services.browseAll')}
                  </Link>
                )
              }
            />
          ) : (
            <div className="rows">
              {vendors.map((v, i) => (
                <VendorRow key={v.id} vendor={v} priority={i < 3} />
              ))}
            </div>
          )}

          {(filters.page > 1 || hasMore) && (
            <nav className="row" aria-label={t('web.find.more')}>
              {filters.page > 1 && (
                <Link className="btn btn-secondary" href={filterHref(base, filters, { page: filters.page - 1 })} rel="prev">
                  ←
                </Link>
              )}
              <span className="small muted">{filters.page}</span>
              {hasMore && (
                <Link className="btn btn-secondary" href={filterHref(base, filters, { page: filters.page + 1 })} rel="next">
                  {t('web.find.more')}
                </Link>
              )}
            </nav>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
