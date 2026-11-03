// Public catalogue reads, done on the server so the page arrives with its content in the HTML —
// search engines and a slow phone both get the vendor's name and price without running JavaScript.
//
// These routes need no login, so they go straight to the API rather than through /api (which is
// there to attach a token). Anything that belongs to one customer is fetched in the browser instead.
import type { Category, City, CuratedPackage, Offer, Paged, PublicEngineService, VendorCard, VendorDetail } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { API_URL } from './tokens';

/** Catalogue pages are the same for everyone, so a short shared cache is safe and worth having. */
const REVALIDATE_SEC = 60;

export class CatalogueError extends Error {
  constructor(readonly status: number) {
    super(`Catalogue request failed: ${status}`);
  }
}

async function get<T>(path: string, lang: Language, query: Record<string, string | number | undefined> = {}, revalidate = REVALIDATE_SEC): Promise<T> {
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  const res = await fetch(`${API_URL}${path}${qs ? `?${qs}` : ''}`, {
    headers: { Accept: 'application/json', 'Accept-Language': lang },
    next: { revalidate },
  });
  if (!res.ok) throw new CatalogueError(res.status);
  return (await res.json()) as T;
}

/** null rather than throwing, for the parts of a page that may simply be empty. */
async function optional<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export const getCategories = (lang: Language) => get<{ items: Category[] }>('/v1/categories', lang);
export const getCities = (lang: Language) => get<{ items: City[] }>('/v1/cities', lang);
export const getOffers = (lang: Language) => get<{ items: Offer[] }>('/v1/offers', lang);
export const getPackages = (lang: Language, eventType?: string) => get<{ items: CuratedPackage[] }>('/v1/packages', lang, { eventType });

export const searchVendors = (lang: Language, query: { category?: string; q?: string; cityId?: number; page?: number; limit?: number; sort?: string }) =>
  get<Paged<VendorCard>>('/v1/vendors', lang, query);

export const getVendor = (lang: Language, id: string) => get<VendorDetail>(`/v1/vendors/${id}`, lang);

export const getVendorServices = (lang: Language, id: string, eventType?: string) =>
  get<{ items: PublicEngineService[] }>(`/v1/vendors/${id}/engine-services`, lang, { eventType });

/** What the home page needs, in one go; a part that fails leaves its section out rather than the page. */
export async function getHome(lang: Language) {
  const [categories, featured, packages, offers] = await Promise.all([
    optional(getCategories(lang)),
    optional(searchVendors(lang, { limit: 8 })),
    optional(getPackages(lang)),
    optional(getOffers(lang)),
  ]);
  return {
    categories: categories?.items ?? [],
    featured: featured?.items ?? [],
    packages: packages?.items ?? [],
    offers: offers?.items ?? [],
  };
}

export { optional as optionalCatalogue };
