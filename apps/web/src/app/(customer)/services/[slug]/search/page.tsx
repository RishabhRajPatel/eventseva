// What a search for one service found — /services/dj/search. Rendered on the server from the path
// and the query string, so a result list is a real, shareable URL that a search engine can read
// and a customer can bookmark.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { ErrorState } from '@/components/States';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getVendorFacets, optionalCatalogue, searchVendors } from '@/lib/server/catalogue';
import { filtersFrom, toVendorQuery, type VendorFilters } from '@/lib/vendor-query';
import { loadService } from '../../load';
import { CategoryResultsView } from './CategoryResultsView';

const PER_PAGE = 20;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function load(slug: string, filters: VendorFilters) {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  const service = await loadService(lang, slug);
  if (service === null) return null;
  if (service === 'unavailable') return { categories: [], category: null, vendors: [], facets: null, hasMore: false, failed: true };

  // The list and its counts are asked for together and from the same filters, so the sidebar can
  // never describe a different search than the one on screen.
  const query = { category: slug, ...toVendorQuery(filters) };
  const [results, facets] = await Promise.all([
    optionalCatalogue(searchVendors(lang, { ...query, limit: PER_PAGE })),
    optionalCatalogue(getVendorFacets(lang, { category: slug, q: query.q, area: query.area, minRating: query.minRating, maxPricePaise: query.maxPricePaise })),
  ]);
  return {
    categories: service.categories,
    category: service.category,
    vendors: results?.items ?? [],
    facets,
    hasMore: results?.hasMore ?? false,
    failed: results === null,
  };
}

export async function generateMetadata({ params, searchParams }: PageProps<'/services/[slug]/search'>): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const q = one(query.q) || undefined;
  const loaded = await load(slug, filtersFrom(query)).catch(() => null);
  if (!loaded?.category) return { title: 'Search', robots: { index: false, follow: false } };
  const name = loaded.category.name;
  return {
    title: q ? `${name} matching “${q}” in Prayagraj` : `${name} in Prayagraj`,
    description: `Compare ${name} in Prayagraj on EventSeva: real prices, ratings and dates you can check before you book.`,
    // A text search is one customer's query, not a page worth indexing on its own; the service's
    // own list is. Both point at the one URL that should rank.
    alternates: { canonical: `/services/${loaded.category.slug}/search` },
    ...(q ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function ServiceSearchPage({ params, searchParams }: PageProps<'/services/[slug]/search'>) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const filters = filtersFrom(query);

  const loaded = await load(slug, filters);
  if (!loaded) notFound();
  if (!loaded.category) {
    return (
      <div className="page stack">
        <ErrorState error={null} />
      </div>
    );
  }
  return (
    <CategoryResultsView
      categories={loaded.categories}
      category={loaded.category}
      vendors={loaded.vendors}
      facets={loaded.facets}
      hasMore={loaded.hasMore}
      failed={loaded.failed}
      filters={filters}
    />
  );
}
