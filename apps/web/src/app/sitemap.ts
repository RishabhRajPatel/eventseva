import type { MetadataRoute } from 'next';
import { getCategories, optionalCatalogue, searchVendors } from '@/lib/server/catalogue';

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3002').replace(/\/$/, '');

/**
 * At most hourly. In practice it is the catalogue's own 60-second cache that decides, because a
 * route is only as fresh as the fetches inside it — which is fine: this is cheap to rebuild.
 */
export const revalidate = 3600;

/**
 * The fixed pages, one per category, and the vendors themselves. Only approved vendors are in the
 * search the API answers, so only those appear here.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [categories, vendors] = await Promise.all([
    optionalCatalogue(getCategories('en')),
    optionalCatalogue(searchVendors('en', { limit: 50 })),
  ]);

  const fixed = ['', '/search', '/services', '/packages', '/help'].map((path) => ({
    url: `${siteUrl}${path}`,
    changeFrequency: 'daily' as const,
    priority: path === '' ? 1 : 0.7,
  }));

  return [
    ...fixed,
    // A service's own page, and the list of its vendors. `/search?category=…` used to stand in for
    // both; it now redirects to the second of these, so only these two are offered.
    ...(categories?.items ?? []).flatMap((c) => [
      { url: `${siteUrl}/services/${encodeURIComponent(c.slug)}`, changeFrequency: 'daily' as const, priority: 0.9 },
      { url: `${siteUrl}/services/${encodeURIComponent(c.slug)}/search`, changeFrequency: 'daily' as const, priority: 0.8 },
    ]),
    ...(vendors?.items ?? []).map((v) => ({
      url: `${siteUrl}/vendors/${v.id}`,
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    })),
  ];
}
