// Every error the API can send has a sentence, in both languages.
//
// docs/UX.md §5: never a raw code. i18next renders the key itself when a string is missing, so a
// code added to KNOWN_ERRORS without text would put `errors.SOMETHING_NEW` on a customer's screen
// at the worst moment. This is the guard that makes that a failing test instead.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KNOWN_ERRORS, byStatus, COUPON_REASONS } from './error-keys.ts';

const load = (name: string) => JSON.parse(readFileSync(new URL(`./i18n/${name}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
const en = load('en');
const hi = load('hi');

const at = (bundle: unknown, key: string) => key.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], bundle);

/** i18next counts with `_one` / `_other`, so a counted message has no bare key. */
const present = (bundle: unknown, key: string) => at(bundle, key) !== undefined || at(bundle, `${key}_one`) !== undefined;

/** Everything `errorText` can ask for: every code, every status fallback, every coupon reason. */
const ALL_KEYS = [
  ...KNOWN_ERRORS.map((c) => `errors.${c}`),
  ...[0, 400, 401, 403, 404, 409, 422, 429, 500, 503].map(byStatus),
  ...Object.values(COUPON_REASONS),
  'errors.OTP_LIMIT_UNTIL',
  'errors.NOT_AVAILABLE_COUNT',
  'errors.RANGE_BETWEEN',
  'errors.RANGE_AT_LEAST',
  'common.errorBody',
  'common.errorTitle',
  // The offline banner's three states.
  'offline.banner',
  'offline.back',
  'offline.title',
  'offline.body',
  'offline.retry',
];

for (const [lang, bundle] of [
  ['English', en],
  ['Hindi', hi],
] as const) {
  test(`every error has a sentence in ${lang}`, () => {
    const missing = [...new Set(ALL_KEYS)].filter((k) => !present(bundle, k));
    assert.deepEqual(missing, [], `${missing.length} key(s) would render as a raw code in ${lang}`);
  });
}

test('the two bundles have not drifted apart', () => {
  const onlyEn = [...new Set(ALL_KEYS)].filter((k) => present(en, k) && !present(hi, k));
  const onlyHi = [...new Set(ALL_KEYS)].filter((k) => present(hi, k) && !present(en, k));
  assert.deepEqual({ onlyEn, onlyHi }, { onlyEn: [], onlyHi: [] });
});

test('no sentence is left as its own key or as placeholder text', () => {
  const suspicious: string[] = [];
  for (const key of new Set(ALL_KEYS)) {
    for (const [lang, bundle] of [
      ['en', en],
      ['hi', hi],
    ] as const) {
      const value = at(bundle, key) ?? at(bundle, `${key}_one`);
      if (typeof value !== 'string') continue;
      // A string that is just the code, or obviously unfinished.
      if (value === key || /^errors\./.test(value) || /^(TODO|FIXME|xxx)/i.test(value) || value.trim() === '') {
        suspicious.push(`${lang}:${key} = ${JSON.stringify(value)}`);
      }
    }
  }
  assert.deepEqual(suspicious, []);
});

test('a Hindi sentence is actually in Hindi, not copied English', () => {
  // Not every string must differ (a code like "GST" may not), but the body of the error messages
  // should be Devanagari. Spot-check the ones a customer meets in a booking.
  for (const key of ['errors.SLOT_TAKEN', 'errors.PRICE_CHANGED', 'errors.NETWORK', 'offline.banner', 'common.errorTitle']) {
    const value = at(hi, key);
    assert.equal(typeof value, 'string', key);
    assert.match(value as string, /[ऀ-ॿ]/, `${key} has no Devanagari: ${String(value)}`);
  }
});
