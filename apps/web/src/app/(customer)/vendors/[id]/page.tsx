// A vendor's page: who they are, their photos, what they offer and how to book it. Rendered on the
// server with its own title and description, so it can be shared and found.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import type { Paged, Review } from '@eventseva/app-shared';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { CatalogueError, getVendor, getVendorServices, optionalCatalogue } from '@/lib/server/catalogue';
import { API_URL } from '@/lib/server/tokens';
import { VendorView } from './VendorView';

async function load(id: string) {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  try {
    const vendor = await getVendor(lang, id);
    const [services, reviews] = await Promise.all([
      optionalCatalogue(getVendorServices(lang, id)),
      optionalCatalogue(
        fetch(`${API_URL}/v1/vendors/${id}/reviews`, { headers: { Accept: 'application/json', 'Accept-Language': lang }, next: { revalidate: 60 } }).then((r) => {
          if (!r.ok) throw new CatalogueError(r.status);
          return r.json() as Promise<Paged<Review>>;
        }),
      ),
    ]);
    return { vendor, services: services?.items ?? [], reviews: reviews?.items ?? [] };
  } catch (e) {
    // A vendor who was never approved, or an id someone made up, is a missing page — not an error.
    if (e instanceof CatalogueError && e.status === 404) return null;
    throw e;
  }
}

export async function generateMetadata({ params }: PageProps<'/vendors/[id]'>): Promise<Metadata> {
  const { id } = await params;
  const loaded = await load(id).catch(() => null);
  if (!loaded) return { title: 'Vendor', robots: { index: false, follow: false } };
  const { vendor } = loaded;
  const where = [vendor.area, vendor.city.name].filter(Boolean).join(', ');
  return {
    title: `${vendor.businessName} — ${vendor.category.name}`,
    description: vendor.about?.slice(0, 160) ?? `${vendor.category.name} in ${where}. Check dates and prices, and book on EventSeva.`,
    alternates: { canonical: `/vendors/${vendor.id}` },
  };
}

export default async function VendorPage({ params }: PageProps<'/vendors/[id]'>) {
  const { id } = await params;
  const loaded = await load(id);
  if (!loaded) notFound();
  return <VendorView vendor={loaded.vendor} services={loaded.services} reviews={loaded.reviews} />;
}
