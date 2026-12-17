// Every `t('…')` the website calls has a string, in both languages, in the bundle that side loads.
//
// This exists because the alternative kept happening: a key added to a screen without a string,
// and i18next renders the key itself — so `web.footer.about` and `WEB.FOOTER.EXPLOREHEADING`
// appeared on a real page. docs/UX.md §5 says never a raw code; this is the guard that enforces it
// for the website, the way error-i18n.test.ts does for the API's error codes.
//
// The two sides load different bundles: the dashboard mounts the Partner app's
// (src/i18n/partner.ts), everything else the customer's. Checking a dashboard key against the
// customer bundle is how `rent.title` looked present while rendering raw — it exists in one and
// not the other.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { KNOWN_ERRORS, chooseError } from '../../../../packages/app-shared/src/error-keys.ts';
import { withErrorCodes } from '../i18n/merge-errors.ts';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const I18N = fileURLToPath(new URL('../../../../packages/app-shared/src/i18n/', import.meta.url));

const bundle = (name: string) => JSON.parse(readFileSync(join(I18N, `${name}.json`), 'utf8')) as Record<string, unknown>;
const BUNDLES = {
  customer: [bundle('en'), bundle('hi')],
  partner: [bundle('partner-en'), bundle('partner-hi')],
} as const;

const at = (o: unknown, key: string) => key.split('.').reduce<unknown>((acc, part) => (acc as Record<string, unknown> | undefined)?.[part], o);
/** i18next counts with `_one` / `_other`, so a counted message has no bare key. */
const present = (b: unknown, key: string) => at(b, key) !== undefined || at(b, `${key}_one`) !== undefined;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? tsxFiles(full) : full.endsWith('.tsx') ? [full] : [];
  });
}

/** Only literal keys. A computed one (`t(\`status.${s}.pill\`)`) cannot be checked from here. */
const KEY = /\bt\('([a-zA-Z][\w]*(?:\.[\w]+)+)'/g;

function keysBySide() {
  const found = { customer: new Map<string, string>(), partner: new Map<string, string>() };
  for (const file of tsxFiles(SRC)) {
    const side = relative(SRC, file).split(sep).includes('partner') ? 'partner' : 'customer';
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(KEY)) {
      if (!found[side].has(match[1])) found[side].set(match[1], relative(SRC, file));
    }
  }
  return found;
}

const found = keysBySide();

for (const side of ['customer', 'partner'] as const) {
  test(`every key the ${side} side uses has a string in both languages`, () => {
    const [en, hi] = BUNDLES[side];
    const missing = [...found[side]]
      .filter(([key]) => !present(en, key) || !present(hi, key))
      .map(([key, file]) => `${key}  (${file}${!present(en, key) ? ', no English' : ''}${!present(hi, key) ? ', no Hindi' : ''})`);
    assert.deepEqual(missing, [], `${missing.length} key(s) would render as a raw key`);
  });
}

// Every dashboard screen renders an API failure through the shared `errorText()`, which asks for
// `errors.<CODE>`. The partner bundle keys its errors by its own wording instead, so those lookups
// all missed and a vendor who asked for a second OTP too quickly was shown `errors.OTP_TOO_SOON`.
// src/i18n/partner.ts now lays the codes underneath the partner's own strings; this is the guard.
test('every API error code resolves on the dashboard, in both languages', () => {
  const codes = [...KNOWN_ERRORS, 'SOMETHING_THE_API_ADDED_LATER'];
  const missing: string[] = [];
  for (const lng of ['en', 'hi'] as const) {
    // The dashboard's own merge, not a re-statement of it: if partner.ts stops merging, this fails.
    const merged = withErrorCodes(bundle(`partner-${lng}`), bundle(lng));
    for (const code of codes) {
      const { key } = chooseError(code, 500);
      if (!present(merged, key)) missing.push(`${key} (${lng})`);
    }
  }
  assert.deepEqual(missing, [], `${missing.length} code(s) would render as a raw key on a vendor screen`);
});

test('the scan actually found keys, so a silent zero cannot pass', () => {
  assert.ok(found.customer.size > 100, `only ${found.customer.size} customer keys found`);
  assert.ok(found.partner.size > 50, `only ${found.partner.size} partner keys found`);
});
