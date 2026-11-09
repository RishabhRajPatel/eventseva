import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterHref, filtersFrom, NO_FILTERS, toggleArea, toVendorQuery } from './vendor-query.ts';

test('reads what a URL asks for', () => {
  const f = filtersFrom({ q: ' dj ', area: ['Civil Lines', 'Katra'], rated: '1', budget: '500000', sort: 'priceLow', page: '3' });
  assert.deepEqual(f, { q: 'dj', areas: ['Civil Lines', 'Katra'], rated: true, maxPricePaise: 500_000, sort: 'priceLow', page: 3 });
});

test('an empty URL is no filters at all', () => {
  assert.deepEqual(filtersFrom({}), NO_FILTERS);
});

test('drops what the API would refuse', () => {
  // A budget we do not offer and a sort that does not exist would both be 400s.
  const f = filtersFrom({ budget: '123', sort: 'cheapest', page: '-2', rated: 'yes' });
  assert.equal(f.maxPricePaise, null);
  assert.equal(f.sort, 'recommended');
  assert.equal(f.page, 1);
  assert.equal(f.rated, false);
});

test('one area is as good as a list of one', () => {
  assert.deepEqual(filtersFrom({ area: 'Katra' }).areas, ['Katra']);
  assert.deepEqual(filtersFrom({ area: ['Katra', 'Katra', ' '] }).areas, ['Katra']);
});

test('the default sort is never written into the URL', () => {
  assert.equal(filterHref('/search', NO_FILTERS), '/search');
  assert.equal(filterHref('/search', NO_FILTERS, { sort: 'recommended' }), '/search');
  assert.equal(filterHref('/search', NO_FILTERS, { sort: 'rating' }), '/search?sort=rating');
});

test('changing a filter goes back to page 1, changing the page does not', () => {
  const f = { ...NO_FILTERS, page: 4, sort: 'rating' as const };
  assert.equal(filterHref('/search', f, { sort: 'name' }), '/search?sort=name');
  assert.equal(filterHref('/search', f, { page: 5 }), '/search?sort=rating&page=5');
});

test('every filter survives a round trip through the URL', () => {
  const f = filtersFrom({ q: 'tent', area: ['Civil Lines'], rated: '1', budget: '2500000', sort: 'name', page: '2' });
  const href = filterHref('/search', f, { page: f.page });
  const back = filtersFrom(Object.fromEntries(new URLSearchParams(href.split('?')[1])));
  assert.deepEqual({ ...back, areas: back.areas }, f);
});

test('areas tick on and off', () => {
  assert.deepEqual(toggleArea([], 'Katra'), ['Katra']);
  assert.deepEqual(toggleArea(['Katra', 'Civil Lines'], 'Katra'), ['Civil Lines']);
});

test('"rated" becomes the rating the API filters on, not a flag it would reject', () => {
  assert.equal(toVendorQuery({ ...NO_FILTERS, rated: true }).minRating, 4);
  assert.equal(toVendorQuery(NO_FILTERS).minRating, undefined);
  // An empty text search is left out rather than sent as an empty string.
  assert.equal(toVendorQuery(NO_FILTERS).q, undefined);
});
