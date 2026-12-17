// Every request that creates a booking must send an idempotency key that survives a retry.
//
// This exists because it already went wrong once. The rental form minted its key *inside* the send
// handler, so each attempt carried a different one. The server keys on (customer, key), so a
// different key is a different order — and the moment a retry is most likely is a timeout, which is
// exactly when the first attempt may already have booked. The customer ended up with two rentals
// holding the stock twice, and the catch block re-enabled the button to help them do it.
//
// `packages/app-shared/src/idempotency.ts` says all of this in its own doc comment and exports the
// helper that gets it right; `BookView` and `CartView` used it and the rental form did not. Reading
// the code was not enough to catch that, so this is the guard, in the same spirit as
// i18n-keys.test.ts — a rule about the source, enforced by a test rather than by remembering.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, found);
    else if (/\.tsx?$/.test(entry) && !entry.endsWith('.test.ts')) found.push(full);
  }
  return found;
}

/**
 * The key must come from a holder that outlives one attempt — `idempotency()` kept in a ref, read
 * through `keyFor(body)`. A call that mints a key in place (`newIdempotencyKey()`, `newKey()`) is
 * the bug: it changes on every attempt, which makes the header decorative.
 */
const HEADER = /['"]Idempotency-Key['"]\s*:\s*([^,\n}]+)/g;
const HELD = /\.keyFor\(/;

test('every Idempotency-Key the website sends is held across retries, not minted per attempt', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const [, expression] of text.matchAll(HEADER)) {
      if (!HELD.test(expression)) offenders.push(`${relative(SRC, file)}: Idempotency-Key: ${expression.trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `These send an idempotency key that changes on every attempt, so a retry after a timeout books a second time.\n` +
      `Hold one key per request instead: \`const keys = useRef(idempotency())\` and \`keys.current.keyFor(body)\`,\n` +
      `then \`keys.current.done()\` once it has succeeded.\n\n${offenders.join('\n')}`,
  );
});

test('the booking and cart forms do send one', () => {
  const senders = sourceFiles(SRC).filter((f) => /['"]Idempotency-Key['"]/.test(readFileSync(f, 'utf8')));
  const names = senders.map((f) => relative(SRC, f).replace(/\\/g, '/'));
  // If a screen stops sending the header entirely the rule above would pass vacuously, so the
  // three that create bookings are named here.
  for (const expected of ['book/', 'cart/', 'rent/']) {
    assert.ok(names.some((n) => n.includes(expected)), `no Idempotency-Key found in a ${expected} screen (found: ${names.join(', ') || 'none'})`);
  }
});
