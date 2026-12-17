'use client';

// What narrows the list. It is one plain GET form submitting to the page it is already on, so the
// filters work with JavaScript switched off and every combination of them has its own URL.
//
// The number beside an area is the real one: the API counts it over the whole result, not over the
// twenty vendors on this page, and an area's own count ignores the area filter — so ticking
// "Civil Lines (3)" shows three vendors, and the number does not change under the tick. Only
// filters the server can apply are drawn here.
//
// On a phone the same form is a sheet: a sidebar sitting below twenty results is a sidebar nobody
// finds. It is a <details>, so opening it needs no JavaScript either.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { BUDGETS, rupees, type Category, type VendorFacets } from '@eventseva/app-shared';
import { activeFilters, filterHref, NO_FILTERS, type VendorFilters } from '@/lib/vendor-query';

interface Props {
  /** The page the form submits back to. */
  base: string;
  filters: VendorFilters;
  facets: VendorFacets | null;
  /** The other services, when this page is not about one in particular. */
  services?: { categories: Category[]; active: string };
}

export function FilterSidebar({ base, filters, facets, services }: Props) {
  const { t } = useTranslation();
  const active = activeFilters(filters);
  const areas = facets?.areas ?? [];

  return (
    <aside className="results-aside stack">
      {/* Closed by default, which is what a phone wants; on a desktop the stylesheet shows the
          panel regardless and drops the opener. */}
      <details className="filter-sheet">
        <summary>
          {t('web.find.filters')}
          {active > 0 ? ` (${active})` : ''}
        </summary>

        <form className="card stack filter-sheet-panel" method="get" action={base} aria-label={t('web.find.filters')}>
          {/* No "Filters" heading: every section below names itself, so it would be a label on a
              label. What does belong here is how many are on, and the way to turn them all off. */}
          {active > 0 && (
            <div className="spread filters-applied">
              <span className="small muted">{t('web.find.applied', { count: active })}</span>
              <Link className="small" href={filterHref(base, NO_FILTERS)}>
                {t('search.clearFilters')}
              </Link>
            </div>
          )}

          {/* The sort travels with the form: changing a filter must not quietly reorder the list. */}
          {filters.sort !== 'recommended' && <input type="hidden" name="sort" value={filters.sort} />}

          {/* The label is for readers only: the placeholder already says what the field takes, and
              a second line of text above it would push the filters themselves further down. */}
          <label className="filter-search">
            <span aria-hidden="true">🔍</span>
            <span className="visually-hidden">{t('web.find.query')}</span>
            {/* No browser history dropdown over the filters: it is the browser's list of whatever
                this person last typed into any field named `q`, not ours, and it covers the
                sidebar it drops out of. */}
            <input type="search" name="q" autoComplete="off" defaultValue={filters.q} placeholder={t('web.find.queryPlaceholder')} />
          </label>

          {areas.length > 0 && (
            <fieldset className="filter-group">
              <legend>{t('web.find.areas')}</legend>
              <div className="stack" style={{ gap: '0.25rem' }}>
                {areas.map((a) => (
                  <label key={a.area} className="facet">
                    <input type="checkbox" name="area" value={a.area} defaultChecked={filters.areas.includes(a.area)} />
                    <span className="grow">{a.area}</span>
                    {/* In brackets, so a number at the end of a row reads as "how many", not as
                        part of the area's name. */}
                    <span className="small muted">({a.count})</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="filter-group">
            <legend>{t('web.find.rating')}</legend>
            <label className="facet">
              <input type="checkbox" name="rated" value="1" defaultChecked={filters.rated} />
              <span className="grow">{t('search.rating4')}</span>
            </label>
          </fieldset>

          <fieldset className="filter-group">
            <legend>{t('search.budget')}</legend>
            <div className="stack" style={{ gap: '0.25rem' }}>
              <label className="facet">
                <input type="radio" name="budget" value="" defaultChecked={filters.maxPricePaise === null} />
                <span className="grow">{t('search.anyBudget')}</span>
              </label>
              {BUDGETS.map((paise) => (
                <label key={paise} className="facet">
                  <input type="radio" name="budget" value={paise} defaultChecked={filters.maxPricePaise === paise} />
                  <span className="grow">{t('search.budgetUpTo', { price: rupees(paise) })}</span>
                </label>
              ))}
            </div>
            <p className="tiny muted">{t('search.budgetHint')}</p>
          </fieldset>

          <div className="filter-sheet-actions">
            {active > 0 && (
              <Link className="btn btn-secondary" href={filterHref(base, NO_FILTERS)}>
                {t('search.clearFilters')}
              </Link>
            )}
            <button className="btn" type="submit">
              {t('web.find.apply')}
            </button>
          </div>
        </form>
      </details>

      {services && services.categories.length > 0 && (
        <nav className="card stack" aria-label={t('web.services.other')}>
          <h2 className="filters-title">{t('web.services.other')}</h2>
          {/* Links, not tick-boxes: a service is a page of its own, so choosing one goes there. */}
          <div className="chips">
            {services.categories.map((c) => (
              <Link
                key={c.id}
                className={`chip${c.slug === services.active ? ' selected' : ''}`}
                href={`/services/${encodeURIComponent(c.slug)}/search${filters.q ? `?q=${encodeURIComponent(filters.q)}` : ''}`}
              >
                {c.name}
              </Link>
            ))}
          </div>
        </nav>
      )}
    </aside>
  );
}
