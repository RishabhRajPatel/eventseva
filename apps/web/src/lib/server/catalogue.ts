// Public catalogue reads, done on the server so the page arrives with its content in the HTML —
// search engines and a slow phone both get the vendor's name and price without running JavaScript.
//
// These routes need no login, so they go straight to the API rather than through /api (which is
// there to attach a token). Anything that belongs to one customer is fetched in the browser instead.
import type { Category, City, CuratedPackage, Offer, Paged, PublicEngineService, VendorCard, VendorDetail, VendorFacets, VendorSort } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { isId } from '../ids';
import { API_URL } from './tokens';

/** Catalogue pages are the same for everyone, so a short shared cache is safe and worth having. */
const REVALIDATE_SEC = 60;

export class CatalogueError extends Error {
  constructor(readonly status: number) {
    super(`Catalogue request failed: ${status}`);
  }
}

type QueryValue = string | number | undefined | string[];

async function get<T>(path: string, lang: Language, query: Record<string, QueryValue> = {}, revalidate = REVALIDATE_SEC): Promise<T> {
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== '' && (!Array.isArray(v) || v.length > 0))
    // A filter that can be chosen more than once (areas) is repeated, which is how the API reads it.
    .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((one) => `${encodeURIComponent(k)}=${encodeURIComponent(String(one))}`))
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

/** Everything a vendor list can be narrowed by. The facet counts are read with the same shape. */
export interface VendorQuery {
  category?: string;
  q?: string;
  cityId?: number;
  area?: string[];
  minRating?: number;
  maxPricePaise?: number;
  page?: number;
  limit?: number;
  sort?: VendorSort;
}

export const searchVendors = (lang: Language, query: VendorQuery) => get<Paged<VendorCard>>('/v1/vendors', lang, { ...query });

/** How many vendors these filters match in total, and the areas they are in. */
export const getVendorFacets = (lang: Language, query: Omit<VendorQuery, 'page' | 'limit' | 'sort'>) =>
  get<VendorFacets>('/v1/vendors/facets', lang, { ...query });

/**
 * An id out of the URL that is not an id at all is a missing vendor, not a failed request: the API
 * answers 400 for it, and a page that only expects 404 would turn `/vendors/does-not-exist` into a
 * 500. Answering 404 here is both the truthful status and one fewer request that could only fail.
 *
 * Deliberately narrow — the API's other 400s mean a real mistake in the query we sent, and those
 * should keep surfacing as errors rather than quietly rendering as an empty page.
 */
async function byId<T>(id: string, path: (id: string) => string, lang: Language, query?: Record<string, string | number | undefined>): Promise<T> {
  if (!isId(id)) throw new CatalogueError(404);
  return get<T>(path(id), lang, query);
}

export const getVendor = (lang: Language, id: string) => byId<VendorDetail>(id, (v) => `/v1/vendors/${v}`, lang);

export const getVendorServices = (lang: Language, id: string, eventType?: string) =>
  byId<{ items: PublicEngineService[] }>(id, (v) => `/v1/vendors/${v}/engine-services`, lang, { eventType });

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
