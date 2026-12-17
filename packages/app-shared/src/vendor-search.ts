// The choices a vendor list offers, named once so the app's filter sheet and the website's sidebar
// offer the same ones under the same words. The server applies all of them (see
// `GET /v1/vendors`), so a filtered list is counted and paged by the database rather than by
// whichever page happens to be loaded.
import type { VendorSort } from './types';

/** ₹5,000 · ₹25,000 · ₹1,00,000, in paise. Compared with a vendor's cheapest published service. */
export const BUDGETS = [500_000, 2_500_000, 10_000_000] as const;

/** "Rated, and at least this well." A vendor nobody has rated is not a four-star vendor. */
export const MIN_RATING = 4;

/** Everything but `nearest`, which is only offered where there is a venue pin to measure from. */
export type OfferedSort = Exclude<VendorSort, 'nearest'>;

/** In the order they are offered. The first is the default and is never written into a URL. */
export const VENDOR_SORTS = ['recommended', 'rating', 'priceLow', 'name'] as const satisfies readonly OfferedSort[];

/**
 * The word each order is offered under. `recommended` is the server's own order — featured first,
 * then best rated — which the app has always called "Popular"; it keeps that word here rather than
 * gaining a second name for one thing.
 */
export const SORT_LABEL_KEY: Record<OfferedSort, string> = {
  recommended: 'search.sortBy.popular',
  rating: 'search.sortBy.rating',
  priceLow: 'search.sortBy.priceLow',
  name: 'search.sortBy.name',
};

/** A `sort` out of a URL, or the default when it is missing or not one we offer. */
export const vendorSort = (value: string | undefined): OfferedSort =>
  (VENDOR_SORTS as readonly string[]).includes(value ?? '') ? (value as OfferedSort) : 'recommended';
