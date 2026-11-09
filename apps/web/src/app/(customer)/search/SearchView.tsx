'use client';

// Vendors across every service: the same results layout as a service's own page — what narrows the
// list down the left, how it is ordered across the top, one wide row per vendor — with the service
// left open.
//
// Choosing one service leaves this page: each has its own results page (`/services/<slug>/search`),
// and that is where its list lives. This page is the one that spans all of them.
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
  vendors: Card[];
  facets: VendorFacets | null;
  hasMore: boolean;
  failed: boolean;
  filters: VendorFilters;
}

const BASE = '/search';

export function SearchView({ categories, vendors, facets, hasMore, failed, filters }: Props) {
  const { t } = useTranslation();
  const narrowed = activeFilters(filters) > 0;

  return (
    <div className="results">
      <ResultsBar categories={categories} category={null} q={filters.q} />

      <div className="page">
        <div className="results-row">
        <FilterSidebar base={BASE} filters={filters} facets={facets} services={{ categories, active: '' }} />

        <div className="results-column">
          <div className="spread">
            <h1>{t('web.find.heading')}</h1>
            {facets && <p className="small muted">{t('search.count', { count: facets.total })}</p>}
          </div>

          <ActiveFilters base={BASE} filters={filters} />
          <SortStrip base={BASE} filters={filters} />

          {failed ? (
            <p className="notice notice-error" role="alert">
              {t('web.oops.loadFailed')}
            </p>
          ) : vendors.length === 0 ? (
            <EmptyState
              icon="🔍"
              title={t('search.emptyTitle')}
              body={t('search.emptyBody')}
              actions={
                narrowed ? (
                  <Link className="btn" href={filterHref(BASE, NO_FILTERS)}>
                    {t('search.clearFilters')}
                  </Link>
                ) : null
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
                <Link className="btn btn-secondary" href={filterHref(BASE, filters, { page: filters.page - 1 })} rel="prev">
                  ←
                </Link>
              )}
              <span className="small muted">{filters.page}</span>
              {hasMore && (
                <Link className="btn btn-secondary" href={filterHref(BASE, filters, { page: filters.page + 1 })} rel="next">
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
