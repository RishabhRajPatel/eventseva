// A service's own page — /services/dj, /services/catering — with its own title, description and
// canonical URL, so one service is one shareable, findable page rather than a filter on another.
//
// Nothing here knows which services exist: the slug is resolved against the published catalogue,
// and a slug no admin has published is a 404.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { ErrorState } from '@/components/States';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getOffers, optionalCatalogue, searchVendors } from '@/lib/server/catalogue';
import { loadService } from '../load';
import { CategoryView } from './CategoryView';

/** Enough to fill the row under the card; one more than that only tells us there is more. */
const SHOWN = 8;

async function load(slug: string) {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  const service = await loadService(lang, slug);
  if (service === null) return null;
  if (service === 'unavailable') return { categories: [], category: null, offers: [], vendors: [], hasMore: false, failed: true };

  const [offers, results] = await Promise.all([
    optionalCatalogue(getOffers(lang)),
    optionalCatalogue(searchVendors(lang, { category: slug, limit: SHOWN })),
  ]);
  return {
    categories: service.categories,
    category: service.category,
    offers: offers?.items ?? [],
    vendors: results?.items ?? [],
    hasMore: results?.hasMore ?? false,
    failed: results === null,
  };
}

export async function generateMetadata({ params }: PageProps<'/services/[slug]'>): Promise<Metadata> {
  const { slug } = await params;
  const loaded = await load(slug).catch(() => null);
  if (!loaded?.category) return { title: 'Service', robots: { index: false, follow: false } };
  const name = loaded.category.name;
  return {
    title: `${name} in Prayagraj`,
    description: `Book ${name} in Prayagraj on EventSeva — real prices, real dates, and vendors you can check before you pay.`,
    alternates: { canonical: `/services/${loaded.category.slug}` },
  };
}

export default async function ServicePage({ params }: PageProps<'/services/[slug]'>) {
  const { slug } = await params;
  const loaded = await load(slug);
  // A service nobody has published is a missing page. An outage is not: that comes back with
  // `category` set to null and `failed`, and says so on the page.
  if (!loaded) notFound();
  if (!loaded.category) {
    return (
      <div className="page stack">
        <ErrorState error={null} />
      </div>
    );
  }
  return (
    <CategoryView
      categories={loaded.categories}
      category={loaded.category}
      offers={loaded.offers}
      vendors={loaded.vendors}
      hasMore={loaded.hasMore}
      failed={loaded.failed}
    />
  );
}
