// Finding vendors. Rendered on the server from the query string, so a filtered list is a real,
// shareable URL — /search?category=dj — that a search engine can read and a customer can bookmark.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getCategories, optionalCatalogue, searchVendors } from '@/lib/server/catalogue';
import { SearchView } from './SearchView';

export const metadata: Metadata = {
  title: 'Find vendors in Prayagraj',
  description: 'Search halls, DJs, cooks, photographers, tents and wedding cars in Prayagraj by category, area and price.',
};

const PER_PAGE = 20;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SearchPage({ searchParams }: PageProps<'/search'>) {
  const params = await searchParams;
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);

  const category = one(params.category) || undefined;
  const q = one(params.q) || undefined;
  const page = Math.max(1, Number(one(params.page) ?? 1) || 1);

  const [categories, results] = await Promise.all([
    optionalCatalogue(getCategories(lang)),
    optionalCatalogue(searchVendors(lang, { category, q, page, limit: PER_PAGE })),
  ]);

  return (
    <SearchView
      categories={categories?.items ?? []}
      vendors={results?.items ?? []}
      hasMore={results?.hasMore ?? false}
      failed={results === null}
      category={category ?? ''}
      q={q ?? ''}
      page={page}
    />
  );
}
