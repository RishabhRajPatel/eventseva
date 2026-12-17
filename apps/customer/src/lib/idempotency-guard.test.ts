// An idempotency key must be stored before it is sent, never minted at the moment of sending.
//
// This is the app's half of the rule the website's src/lib/idempotency-guard.test.ts enforces.
// It exists because it already went wrong on the website: the rental form called
// `newIdempotencyKey()` inside its send handler, so every attempt carried a different key. The
// server keys on (customer, key), so a different key is a different order — and the moment a retry
// is most likely is a timeout, which is exactly when the first attempt may already have booked.
//
// The three screens here get it right by hand, each holding a `keyRef` keyed on the request body
// (`packages/app-shared/src/idempotency.ts` says the same thing in one place). Reading the code was
// not enough to notice the website's version was different, so this is the guard.
// Node built-ins, typed here because the app does not ship @types/node — the same way
// src/i18n/i18n.test.ts reaches for them.
const fs: {
  readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(p: string, encoding: 'utf8'): string;
} = jest.requireActual('fs');
const path: { join(...parts: string[]): string; relative(from: string, to: string): string } = jest.requireActual('path');

const SRC = path.join(process.cwd(), 'src');

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** Minting a key is fine; minting it inline in the request that sends it is the bug. */
const MINT = /\b(newIdempotencyKey|newKey)\s*\(/;
/** A key that is being stored rather than spent: kept in a ref, or handed one to keep. */
const STORED = /useRef\s*\(|keyRef|export const|export function/;

describe('idempotency keys', () => {
  it('are stored in a ref, never minted inside the request that sends them', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line: string, i: number) => {
        if (MINT.test(line) && !STORED.test(line)) offenders.push(`${path.relative(SRC, file)}:${i + 1}  ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('are actually sent by the screens that create bookings', () => {
    // Without this the rule above would pass vacuously if a screen stopped sending a key at all.
    const senders = sourceFiles(SRC)
      .filter((f) => /keyRef\.current\.key/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(SRC, f).replace(/\\/g, '/'));
    for (const screen of ['cart', 'engine', 'rent']) {
      expect(senders.some((n) => n.includes(screen))).toBe(true);
    }
  });
});
