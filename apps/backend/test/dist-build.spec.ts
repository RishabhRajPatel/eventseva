// The compiled output, checked as the thing that actually runs.
//
// Every other spec in this suite compiles from `src` at test time, which is exactly how a real
// authorization hole stayed invisible: on 2026-11-17 `GET /v1/admin/overdue-returns` answered 200
// to a verifier against a running server, while the guard sat in `src` and its tests were green.
// `dist/` had been built four days earlier. A suite that only ever reads source cannot see that.
//
// So this file asks two different questions:
//   1. is `dist/` newer than `src/` — i.e. would starting the server serve this checkout?
//   2. do the critical authorization guards survive compilation into `dist/`?
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFreshness, DIST_DIR, explain, newestFile } from '../scripts/check-dist';

/** A throwaway src/dist pair with mtimes we choose, so staleness can be reproduced deliberately. */
function fakeProject(srcAgeMs: number, distAgeMs: number) {
  const root = mkdtempSync(join(tmpdir(), 'dist-fresh-'));
  const src = join(root, 'src');
  const dist = join(root, 'dist');
  mkdirSync(src);
  mkdirSync(dist);
  const srcFile = join(src, 'thing.ts');
  const distFile = join(dist, 'thing.js');
  writeFileSync(srcFile, 'export const a = 1;\n');
  writeFileSync(distFile, 'exports.a = 1;\n');
  const now = Date.now();
  const stamp = (f: string, ms: number) => utimesSync(f, new Date(ms), new Date(ms));
  stamp(srcFile, now - srcAgeMs);
  stamp(distFile, now - distAgeMs);
  return { root, src, dist };
}

describe('stale dist protection', () => {
  it('reproduces the 2026-11-17 scenario: source edited after the last build', () => {
    // Built four days ago, edited today — the exact shape of the bug.
    const { src, dist } = fakeProject(0, 4 * 86_400_000);
    const result = checkFreshness(src, dist);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe('stale');
    // The message has to name the offending files and say what to do, or nobody acts on it.
    const message = explain(result);
    expect(message).toContain('STALE');
    expect(message).toContain('pnpm --filter @eventseva/backend build');
  });

  it('passes when the build came after the edit', () => {
    const { src, dist } = fakeProject(60_000, 0);
    expect(checkFreshness(src, dist).ok).toBe(true);
  });

  it('treats a build finishing in the same millisecond as fresh, not stale', () => {
    const { src, dist } = fakeProject(5_000, 5_000);
    expect(checkFreshness(src, dist).ok).toBe(true);
  });

  it('a missing or half-written dist is reported as its own case, not as stale', () => {
    const { src, root } = fakeProject(0, 0);
    const missing = checkFreshness(src, join(root, 'nope'));
    expect(missing.ok === false && missing.reason).toBe('no-dist');
    const empty = join(root, 'empty');
    mkdirSync(empty);
    const emptied = checkFreshness(src, empty);
    expect(emptied.ok === false && emptied.reason).toBe('empty-dist');
    expect(explain(emptied)).toContain('did not finish');
  });

  it('ignores files that are not .ts / .js, so a stray note never fails a build', () => {
    const { src, dist } = fakeProject(60_000, 0);
    const note = join(src, 'NOTES.md');
    writeFileSync(note, 'written later than everything else\n');
    expect(checkFreshness(src, dist).ok).toBe(true);
    expect(newestFile(src, ['.ts'])!.file.endsWith('thing.ts')).toBe(true);
  });
});

// These need a real build present. `pnpm --filter @eventseva/backend build` makes them run; CI does
// exactly that before the suite. They are skipped rather than failed locally, because a developer
// who has only ever run `pnpm test` has no dist and has broken nothing.
const built = existsSync(DIST_DIR) && !!newestFile(DIST_DIR, ['.js']);

(built ? describe : describe.skip)('compiled output', () => {
  it('dist/ is not older than src/', () => {
    const result = checkFreshness();
    if (!result.ok) throw new Error(explain(result));
    expect(result.ok).toBe(true);
  });

  /**
   * Guards, read off the compiled classes rather than grepped for.
   *
   * `AdminRoles` is `SetMetadata('adminRoles', roles)`, and `AdminAuthGuard` reads that same key at
   * request time — so this asserts the exact thing the server consults. A string search over the
   * emitted JavaScript would pass on a commented-out decorator; this cannot.
   */
  it('critical authorization guards survive compilation', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('reflect-metadata');
    const cases: Array<{ module: string; cls: string; method: string; roles: string[] }> = [
      { module: '../dist/admin/admin-ops.controller', cls: 'AdminOpsController', method: 'overdueReturns', roles: ['support', 'finance'] },
      { module: '../dist/admin/admin-ops.controller', cls: 'AdminOpsController', method: 'bookings', roles: ['support', 'finance'] },
      { module: '../dist/admin/admin-ops.controller', cls: 'AdminOpsController', method: 'payouts', roles: ['finance'] },
      { module: '../dist/admin/admin-ops.controller', cls: 'AdminOpsController', method: 'vendorBank', roles: ['finance'] },
    ];
    for (const { module, cls, method, roles } of cases) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const loaded = require(module) as Record<string, { prototype: Record<string, unknown> }>;
      const handler = loaded[cls]?.prototype?.[method];
      expect(`${cls}.${method} in ${module}`).toBe(handler ? `${cls}.${method} in ${module}` : 'MISSING');
      const actual = Reflect.getMetadata('adminRoles', handler as object) as string[] | undefined;
      expect({ route: `${cls}.${method}`, roles: actual }).toEqual({ route: `${cls}.${method}`, roles });
    }
  });
});
