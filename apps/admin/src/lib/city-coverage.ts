// ADM-36 — which service categories a city is open for.
//
// THE ONE RULE THIS FILE EXISTS TO GET RIGHT: **an empty list means EVERY category, not none.**
// `city_categories` holds the restriction, so no rows is the absence of a restriction. The server
// says so itself (`restricted: ids.length > 0`, and the comment on its coverage query reads "No
// rows at all means the city is open for everything, which is what a new city should be"). Read
// the other way round — empty as "nothing allowed" — a brand-new city would silently show a
// customer no categories at all and refuse every vendor registration, and the screen would look
// like it was working.
//
// Coverage is ENFORCED, not decorative: `GET /v1/categories?cityId=` filters by it and vendor
// registration refuses a category the city is not open for (CATEGORY_NOT_IN_CITY). Until now
// nothing in the panel could set it.
//
// PURE ON PURPOSE — no `./api` import. Every tested module under lib/ is pure (audit, coupons,
// checks, closed-bookings, disputes, intelligence, places), the request itself lives in the view
// as it does for categories, and `node --test` can only load a module that pulls in no browser
// client. The rules below are the part worth testing; the fetch is not.

/** One active top-level category, as the city detail endpoint reports it. */
export interface CoverageRow {
  id: number;
  name: string;
  slug: string;
  /** Whether this city has a row for the category. Meaningless on its own — see `isRestricted`. */
  covered: boolean;
  /** Approved vendors in this city in this category. */
  vendors: number;
}

export interface CityCounts {
  vendors: number;
  liveVendors: number;
  users: number;
  events: number;
  bookings: number;
  upcoming: number;
}

export interface AdminCityDetail {
  id: number;
  name: string;
  nameHi: string;
  state: string;
  isActive: boolean;
  counts: CityCounts;
  coverage: CoverageRow[];
  /** False means "no list, so everything" rather than "nothing". */
  restricted: boolean;
}

export interface CoverageSaved {
  id: number;
  categoryIds: number[];
  restricted: boolean;
}

/** The two paths this feature uses, named once so the view and the tests cannot drift apart. */
export const cityPath = (id: number) => `/v1/admin/cities/${id}`;
export const coveragePath = (id: number) => `/v1/admin/cities/${id}/categories`;

/** Exactly the body `PUT …/categories` expects. An empty array lifts the restriction. */
export const coverageBody = (selected: Iterable<number>): { categoryIds: number[] } => ({ categoryIds: sortedIds(selected) });

/** Stable, de-duplicated order, so two equal selections always produce the same request body. */
export function sortedIds(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * A city is restricted only when at least one category is ticked.
 *
 * Deliberately derived from the selection rather than trusted from `detail.restricted`, so the
 * screen and the request can never disagree about what is about to happen.
 */
export const isRestricted = (selected: Iterable<number>): boolean => sortedIds(selected).length > 0;

/** What the server currently holds, as a selection the form can edit. */
export function selectionFrom(detail: Pick<AdminCityDetail, 'coverage'>): number[] {
  return sortedIds(detail.coverage.filter((c) => c.covered).map((c) => c.id));
}

/** Tick or untick one category; returns a new selection. */
export function toggleCategory(selected: Iterable<number>, id: number): number[] {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return sortedIds(next);
}

/** Nothing to save when the selection matches what the server already has. */
export function isUnchanged(detail: Pick<AdminCityDetail, 'coverage'>, selected: Iterable<number>): boolean {
  const a = selectionFrom(detail);
  const b = sortedIds(selected);
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * What the screen must say about a selection BEFORE it is saved, in the admin's own terms.
 *
 * The empty case is spelled out rather than left to a count, because "0 categories" is exactly
 * the phrasing that would make an unrestricted city look broken.
 */
export function describeSelection(selected: Iterable<number>, total: number): string {
  const n = sortedIds(selected).length;
  if (n === 0) return `Open for all ${total} categories. Customers here see every service EventSeva offers.`;
  if (n === total) return `All ${total} categories ticked. Saving this restricts the city to exactly these — the same list, but recorded as a restriction.`;
  return `Open for ${n} of ${total} categories. Customers here will not see the other ${total - n}.`;
}

/** Vendors already approved in categories the admin is about to close. They keep their profiles. */
export function vendorsLosingCoverage(detail: Pick<AdminCityDetail, 'coverage'>, selected: Iterable<number>): number {
  const keep = new Set(sortedIds(selected));
  if (keep.size === 0) return 0;
  return detail.coverage.filter((c) => !keep.has(c.id)).reduce((sum, c) => sum + c.vendors, 0);
}

// ------------------------------------------------- ADM-36 remaining: who is in a city, and removal
//
// Three routes that `GET /cities/:id` and `PUT /cities/:id/categories` left behind. All four are
// `@AdminRoles('super')`, like the coverage editor above, so nothing here widens anything.

export const cityVendorsPath = (id: number) => `/v1/admin/cities/${id}/vendors`;
export const cityBookingsPath = (id: number) => `/v1/admin/cities/${id}/bookings`;

/** `LIMIT 51 … slice(0, 50)` in both list handlers. The pager needs the 50, not the 51. */
export const CITY_LIST_PAGE = 50;

/** `CityListQuery` is one optional `@IsInt @Min(1) page`. There is no filter and no sort. */
export function cityListQuery(page: number): Record<string, number> {
  return Number.isInteger(page) && page > 1 ? { page } : {};
}

export interface CityListPage<T> {
  items: T[];
  page: number;
  hasMore: boolean;
}

/** `GET /cities/:id/vendors` — every vendor registered in the city, approved ones first. */
export interface CityVendorRow {
  id: string;
  businessName: string;
  status: string;
  /** `vendors.rating_avg` is `numeric(2,1)`, so **pg hands it over as a string**, not a number. */
  ratingAvg: string | number;
  ratingCount: number;
  createdAt: string;
  category: string | null;
  bookings: number;
}

/** `GET /cities/:id/bookings` — bookings whose EVENT is in the city, newest event day first. */
export interface CityBookingRow {
  id: string;
  day: string;
  status: string;
  amountPaise: number;
  bookingType: string;
  vendorName: string;
  eventTitle: string | null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function itemsOf(data: unknown): Record<string, unknown>[] {
  const items = (data as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
}

/** The vendor rows, in the order the server sent them. `ORDER BY approved first, name, id`. */
export function cityVendorRows(data: unknown): CityVendorRow[] {
  return itemsOf(data).map((r) => ({
    id: text(r.id) ?? '',
    businessName: text(r.businessName) ?? '',
    status: text(r.status) ?? '',
    ratingAvg: typeof r.ratingAvg === 'string' || typeof r.ratingAvg === 'number' ? r.ratingAvg : 0,
    ratingCount: count(r.ratingCount),
    createdAt: text(r.createdAt) ?? '',
    category: text(r.category),
    bookings: count(r.bookings),
  }));
}

/** The booking rows, in the order the server sent them. `ORDER BY day DESC, created_at DESC, id`. */
export function cityBookingRows(data: unknown): CityBookingRow[] {
  return itemsOf(data).map((r) => ({
    id: text(r.id) ?? '',
    day: text(r.day) ?? '',
    status: text(r.status) ?? '',
    amountPaise: count(r.amountPaise),
    bookingType: text(r.bookingType) ?? '',
    vendorName: text(r.vendorName) ?? '',
    eventTitle: text(r.eventTitle),
  }));
}

/**
 * A rating, or a dash when nobody has rated.
 *
 * `rating_avg` defaults to 0, so an unrated vendor arrives as "0.0" — and printing that says they
 * were rated badly, which is a claim nobody made. The count is what decides whether there is a
 * rating at all. Same rule as the performance board: a dash is not a zero.
 */
export function ratingText(avg: string | number, ratingCount: number): string {
  if (!ratingCount) return '—';
  const n = typeof avg === 'number' ? avg : Number.parseFloat(avg);
  return Number.isFinite(n) ? n.toFixed(1) : '—';
}

/**
 * What the city detail already shows pointing at this city — the part of the server's refusal test
 * that the panel can actually see.
 *
 * **This cannot predict whether a delete will succeed, and must never be worded as if it could.**
 * The server refuses on `vendors`, `users`, `events` and `coupon_cities`; `GET /cities/:id`
 * reports no coupon figure at all, and its `users` count excludes soft-deleted accounts while the
 * delete check counts them. So an empty list here still means "the server will decide".
 */
export function knownReferences(counts: CityCounts): { label: string; n: number }[] {
  return [
    { label: 'vendor', n: counts.vendors },
    { label: 'customer', n: counts.users },
    { label: 'event', n: counts.events },
  ].filter((r) => r.n > 0);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `knownReferences` as a sentence fragment: "3 vendors, 1 event". */
export function describeReferences(refs: { label: string; n: number }[]): string {
  return refs.map((r) => plural(r.n, r.label)).join(', ');
}

/**
 * The `references` object on a `CITY_IN_USE` 409, read back for the reader.
 *
 * The server already sends a complete English sentence as the message, and the panel shows that
 * rather than rewriting it; this is for the counts beside it, including the `coupons` figure that
 * appears nowhere else in the panel.
 */
export function referencesFromError(details: unknown): { label: string; n: number }[] {
  const refs = (details as { references?: unknown } | null | undefined)?.references;
  if (typeof refs !== 'object' || refs === null) return [];
  const LABELS: Record<string, string> = { vendors: 'vendor', users: 'customer', events: 'event', coupons: 'coupon' };
  return Object.entries(refs as Record<string, unknown>)
    .filter(([, n]) => typeof n === 'number' && n > 0)
    .map(([key, n]) => ({ label: LABELS[key] ?? key, n: n as number }));
}
