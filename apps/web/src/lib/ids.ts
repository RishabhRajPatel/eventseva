// Ids that arrive in a URL.
//
// Every id in a path — a vendor, a service, a booking — comes from whatever someone typed, linked
// or crawled, so it is not necessarily an id at all. The API tells the two cases apart: 400 for a
// value that could not name anything, 404 for a well-formed id that is simply not there. To a page
// they mean the same thing, and the difference matters only in that an unhandled 400 renders as a
// 500 — which search engines and error dashboards both read as "this site is broken" rather than
// "no such page".
//
// Kept free of next/* imports so it can be tested on its own, like proxy-rules.ts.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `value` could name a row. Everything the API issues is a UUID. */
export function isId(value: string | undefined | null): value is string {
  return typeof value === 'string' && UUID.test(value);
}
