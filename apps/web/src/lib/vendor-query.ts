// A vendor list's filters, as they travel in the URL.
//
// Every filter is in the address: a filtered, sorted, paged list is a page someone can bookmark,
// send to the friend who is paying, or come back to — and the server renders it, so it is in the
// HTML rather than assembled after the page loads. The sidebar is a plain GET form over these same
// names, which is why filtering works with JavaScript switched off.
// Imported from the file rather than the package's index on purpose: this module has a unit test,
// and `node --test` loads real files — the index is a barrel of extensionless imports that only a
// bundler can resolve. `vendor-search.ts` itself imports nothing but a type, so it loads anywhere.
import { BUDGETS, MIN_RATING, vendorSort, type OfferedSort } from '@eventseva/app-shared/src/vendor-search.ts';

export interface VendorFilters {
  q: string;
  areas: string[];
  /** The app's "★ 4+": rated, and at least four stars. */
  rated: boolean;
  maxPricePaise: number | null;
  sort: OfferedSort;
  page: number;
}

export const NO_FILTERS: VendorFilters = { q: '', areas: [], rated: false, maxPricePaise: null, sort: 'recommended', page: 1 };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * What a URL is asking for. Anything unrecognised is dropped rather than passed on: a budget the
 * site does not offer, or a sort that does not exist, would otherwise become a request the API has
 * to refuse — and a 400 where the customer expected a list.
 */
export function filtersFrom(params: Record<string, string | string[] | undefined>): VendorFilters {
  const budget = Number(one(params.budget));
  return {
    q: (one(params.q) ?? '').trim(),
    areas: [...new Set(many(params.area).map((a) => a.trim()).filter(Boolean))].slice(0, 20),
    rated: one(params.rated) === '1',
    maxPricePaise: (BUDGETS as readonly number[]).includes(budget) ? budget : null,
    sort: vendorSort(one(params.sort)),
    page: Math.max(1, Number(one(params.page) ?? 1) || 1),
  };
}

/**
 * The same filters as a link, with `changes` applied. Changing a filter returns to page 1 — page 4
 * of the old list is not page 4 of the new one — unless the page itself is what changed.
 */
export function filterHref(base: string, filters: VendorFilters, changes: Partial<VendorFilters> = {}): string {
  const next = { ...filters, ...changes, page: changes.page ?? 1 };
  const s = new URLSearchParams();
  if (next.q) s.set('q', next.q);
  for (const area of next.areas) s.append('area', area);
  if (next.rated) s.set('rated', '1');
  if (next.maxPricePaise) s.set('budget', String(next.maxPricePaise));
  // The default is never written down, so one list has one address.
  if (next.sort !== 'recommended') s.set('sort', next.sort);
  if (next.page > 1) s.set('page', String(next.page));
  const qs = s.toString();
  return `${base}${qs ? `?${qs}` : ''}`;
}

/** The same areas with one of them ticked or unticked. */
export const toggleArea = (areas: string[], area: string) =>
  areas.includes(area) ? areas.filter((a) => a !== area) : [...areas, area];

/** How many filters are narrowing the list — what "Clear all filters" would remove. */
export const activeFilters = (f: VendorFilters) => (f.q ? 1 : 0) + f.areas.length + (f.rated ? 1 : 0) + (f.maxPricePaise ? 1 : 0);

/** The same filters as the API reads them. */
export const toVendorQuery = (f: VendorFilters) => ({
  q: f.q || undefined,
  area: f.areas,
  minRating: f.rated ? MIN_RATING : undefined,
  maxPricePaise: f.maxPricePaise ?? undefined,
  sort: f.sort,
  page: f.page,
});
