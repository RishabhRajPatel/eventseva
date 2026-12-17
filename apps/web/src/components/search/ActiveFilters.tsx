'use client';

// What is narrowing the list right now, each one removable on its own.
//
// Without this row the only way back from four filters is "clear all", which throws away the three
// the customer wanted. Each chip is a link to the same page without that one filter, so removing
// one is a real URL and the back button undoes it.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { rupees } from '@eventseva/app-shared';
import { filterHref, NO_FILTERS, toggleArea, type VendorFilters } from '@/lib/vendor-query';

export function ActiveFilters({ base, filters }: { base: string; filters: VendorFilters }) {
  const { t } = useTranslation();

  const chips: { key: string; label: string; without: Partial<VendorFilters> }[] = [
    ...(filters.q ? [{ key: 'q', label: `“${filters.q}”`, without: { q: '' } }] : []),
    ...filters.areas.map((area) => ({ key: `area:${area}`, label: area, without: { areas: toggleArea(filters.areas, area) } })),
    ...(filters.rated ? [{ key: 'rated', label: t('search.rating4'), without: { rated: false } }] : []),
    ...(filters.maxPricePaise
      ? [{ key: 'budget', label: t('search.budgetUpTo', { price: rupees(filters.maxPricePaise) }), without: { maxPricePaise: null } }]
      : []),
  ];

  if (chips.length === 0) return null;

  return (
    <div className="active-filters">
      {chips.map((c) => (
        // `replace`: one history entry per filter click would make Back undo them one at a time
        // instead of leaving the page.
        <Link key={c.key} replace className="active-filter" href={filterHref(base, filters, c.without)} aria-label={t('web.find.removeFilter', { name: c.label })}>
          {c.label}
          <span className="x" aria-hidden="true">
            ×
          </span>
        </Link>
      ))}
      {chips.length > 1 && (
        <Link replace className="small" href={filterHref(base, NO_FILTERS)}>
          {t('search.clearFilters')}
        </Link>
      )}
    </div>
  );
}
