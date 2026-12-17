// Phase H — the panel's own rules, tested without a browser.
//
// Three things here are easy to get wrong in a way that looks fine on screen:
//
//   * a metric with too small a sample rendering as 0% instead of "—",
//   * money in paise printed as if it were rupees,
//   * an announcement passing the panel's check and then being refused by the server.
//
// All three are pure functions, so all three can be held still and checked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DURATION, evidenceLines, isLive, MOVES_FOR } from './risk.ts';
import { metricText, type Metric } from './revenue.ts';
import { targetSummary, validate, type BroadcastForm } from './broadcasts.ts';

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

test('evidence reads as counts, and money is never printed as paise', () => {
  assert.deepEqual(
    evidenceLines({ failedPayments: 6, bookings: 2 }, rupees),
    ['Failed Payments: 6', 'Bookings: 2'],
  );
  // ₹15,000, not "1500000" — a factor of a hundred is the difference between a shrug and a panic.
  assert.deepEqual(evidenceLines({ valuePaise: 1_500_000 }, rupees), ['Value: ₹15,000']);
  assert.deepEqual(evidenceLines({ kinds: ['adjusted', 'missing'] }, rupees), ['Kinds: adjusted, missing']);
});

test('a window reads in the unit it was written in', () => {
  assert.equal(DURATION(24), '1 day');
  assert.equal(DURATION(24 * 30), '30 days');
  assert.equal(DURATION(6), '6 hours');
});

test('a closed case offers no further moves', () => {
  assert.equal(isLive({ status: 'open' }), true);
  assert.equal(isLive({ status: 'investigating' }), true);
  assert.equal(isLive({ status: 'cleared' }), false);
  assert.deepEqual(MOVES_FOR.cleared, []);
  assert.deepEqual(MOVES_FOR.action_taken, []);
  // From "being looked at" there is no going back to "not looked at".
  assert.ok(!MOVES_FOR.investigating.includes('investigate'));
});

test('too small a sample shows a dash, never a zero', () => {
  const thin: Metric = { value: 0.5, sample: 2, min: 5, enough: false };
  const shown = metricText(thin, 'percent');
  assert.equal(shown.text, '—');
  assert.equal(shown.dim, true);
  // And it says how far off a real figure is, rather than just refusing.
  assert.match(shown.title, /2 of the 5/);
  assert.match(shown.title, /not marked down/);
});

test('a real sample states the figure in the right unit', () => {
  assert.equal(metricText({ value: 0.25, sample: 8, min: 5, enough: true }, 'percent').text, '25%');
  assert.equal(metricText({ value: 4.37, sample: 9, min: 3, enough: true }, 'rating').text, '4.4');
  assert.equal(metricText({ value: 42, sample: 9, min: 5, enough: true }, 'minutes').text, '42 min');
  assert.equal(metricText({ value: 150, sample: 9, min: 5, enough: true }, 'minutes').text, '3 h');
});

test('a metric that was never measured is not an error', () => {
  const shown = metricText(undefined, 'percent');
  assert.equal(shown.text, '—');
  assert.equal(shown.dim, true);
});

const draft = (over: Partial<BroadcastForm> = {}): BroadcastForm => ({
  titleEn: 'New in Prayagraj',
  titleHi: 'प्रयागराज में नया',
  bodyEn: 'Catering vendors are now live.',
  bodyHi: 'कैटरिंग वेंडर अब उपलब्ध हैं।',
  audience: 'customers',
  cityIds: [],
  categoryIds: [],
  ...over,
});

test('an announcement needs both languages', () => {
  assert.deepEqual(validate(draft()), {});
  assert.match(validate(draft({ bodyHi: '' })).bodyHi ?? '', /both languages/);
  assert.match(validate(draft({ titleHi: 'ok' })).titleHi ?? '', /both languages/);
});

test('an announcement may carry one https link and no more', () => {
  assert.deepEqual(validate(draft({ bodyEn: 'Read more at https://eventseva.in/news' })), {});
  assert.match(validate(draft({ bodyEn: 'See https://a.in and https://b.in' })).bodyEn ?? '', /one link/);
  assert.match(validate(draft({ bodyEn: 'See http://a.in' })).bodyEn ?? '', /https/);
});

test('an announcement is refused before the server has to refuse it', () => {
  assert.match(validate(draft({ bodyEn: 'x'.repeat(501) })).bodyEn ?? '', /500 characters at most/);
  assert.match(validate(draft({ titleEn: 'x'.repeat(81) })).titleEn ?? '', /80 characters at most/);
});

test('an empty target list means everybody, not nobody', () => {
  assert.equal(targetSummary({ audience: 'vendors', cities: [], categories: [] }), 'All vendors everywhere');
  assert.equal(
    targetSummary({ audience: 'customers', cities: [{ id: 1, name: 'Prayagraj' }], categories: [] }),
    'All customers in Prayagraj',
  );
  assert.equal(
    targetSummary({ audience: 'vendors', cities: [{ id: 1, name: 'Prayagraj' }], categories: [{ id: 2, name: 'DJ' }] }),
    'All vendors in Prayagraj for DJ',
  );
});
