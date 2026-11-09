// Finding vendors across every service. Rendered on the server from the query string, so a
// filtered, sorted, paged list is a real, shareable URL that a search engine can read and a
// customer can bookmark.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getCategories, getVendorFacets, optionalCatalogue, searchVendors } from '@/lib/server/catalogue';
import { filterHref, filtersFrom, toVendorQuery } from '@/lib/vendor-query';
import { SearchView } from './SearchView';

export const metadata: Metadata = {
  title: 'Find vendors in Prayagraj',
  description: 'Search halls, DJs, cooks, photographers, tents and wedding cars in Prayagraj by area, rating and price.',
};

const PER_PAGE = 20;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SearchPage({ searchParams }: PageProps<'/search'>) {
  const params = await searchParams;
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);

  const category = one(params.category) || undefined;
  const filters = filtersFrom(params);
  const query = toVendorQuery(filters);

  const [categories, results, facets] = await Promise.all([
    optionalCatalogue(getCategories(lang)),
    optionalCatalogue(searchVendors(lang, { ...query, category, limit: PER_PAGE })),
    optionalCatalogue(getVendorFacets(lang, { category, q: query.q, area: query.area, minRating: query.minRating, maxPricePaise: query.maxPricePaise })),
  ]);

  // Every published service now has its own results page, which is the one URL that should hold
  // that list. Links and bookmarks that still filter this page go there rather than showing the
  // same vendors under a second address. A slug nobody publishes is left alone: it has no page to
  // go to, and the empty list below is the honest answer.
  if (category && categories?.items.some((c) => c.slug === category)) {
    redirect(filterHref(`/services/${encodeURIComponent(category)}/search`, filters, { page: filters.page }));
  }

  return (
    <SearchView
      categories={categories?.items ?? []}
      vendors={results?.items ?? []}
      facets={facets}
      hasMore={results?.hasMore ?? false}
      failed={results === null}
      filters={filters}
    />
  );
}
