import type { MetadataRoute } from 'next';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3002';

/**
 * The catalogue is meant to be found; everything behind a login is not. The pages below also set
 * `robots: { index: false }` in their own metadata — this is the same rule said once, where a
 * crawler reads it before fetching anything.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/account/', '/cart', '/checkout/', '/book/', '/rent/', '/login', '/api/', '/auth/'],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
