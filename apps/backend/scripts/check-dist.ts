// Refuses to let the server start on compiled JavaScript older than the TypeScript it came from.
//
// Why this exists. On 2026-11-17 a browser pass found `GET /v1/admin/overdue-returns` answering
// **200 to a verifier**, who must get 403. The guard was in the source and its tests were green —
// but `dist/` had been compiled four days earlier, so `node dist/main.js` was serving code written
// before the guard existed. Nothing could have caught it: Jest compiles from source, so the suite
// was testing code the server was not running.
//
// Production is not where this bites — `apps/backend/Dockerfile` builds inside the image, so a
// container can never be stale. It bites a developer (or an agent) running `node dist/main.js` by
// hand after editing source, which is exactly how it happened. That is the hole this closes.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const BACKEND_DIR = join(__dirname, '..');
export const SRC_DIR = join(BACKEND_DIR, 'src');
export const DIST_DIR = join(BACKEND_DIR, 'dist');

export interface Newest {
  file: string;
  mtimeMs: number;
}

/** The most recently modified file under `dir` with one of `exts`, or null if there are none. */
export function newestFile(dir: string, exts: string[]): Newest | null {
  if (!existsSync(dir)) return null;
  let best: Newest | null = null;
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (exts.some((e) => entry.name.endsWith(e))) {
        const { mtimeMs } = statSync(full);
        if (!best || mtimeMs > best.mtimeMs) best = { file: full, mtimeMs };
      }
    }
  };
  walk(dir);
  return best;
}

export type Freshness =
  | { ok: true; newestSrc: Newest; newestDist: Newest }
  | { ok: false; reason: 'no-dist' | 'empty-dist' | 'stale'; newestSrc: Newest | null; newestDist: Newest | null };

/**
 * Compares the newest `.ts` under `src` with the newest `.js` under `dist`.
 *
 * Mtimes rather than content hashes: `tsc` writes every output on each build, so a successful build
 * always leaves `dist` newer, and anything that touches a source file — an edit, a branch switch,
 * a rebase — correctly marks the build as owed. Equal timestamps count as fresh, because a build
 * finishing in the same millisecond as the edit that triggered it is not evidence of staleness.
 */
export function checkFreshness(srcDir = SRC_DIR, distDir = DIST_DIR): Freshness {
  const newestSrc = newestFile(srcDir, ['.ts']);
  const newestDist = newestFile(distDir, ['.js']);
  if (!existsSync(distDir)) return { ok: false, reason: 'no-dist', newestSrc, newestDist: null };
  if (!newestDist) return { ok: false, reason: 'empty-dist', newestSrc, newestDist: null };
  if (!newestSrc) return { ok: true, newestSrc: { file: srcDir, mtimeMs: 0 }, newestDist };
  if (newestSrc.mtimeMs > newestDist.mtimeMs) return { ok: false, reason: 'stale', newestSrc, newestDist };
  return { ok: true, newestSrc, newestDist };
}

/** The sentence a developer sees when the check fails; it has to say what to do, not just what is wrong. */
export function explain(result: Freshness): string {
  if (result.ok) {
    const ageSec = Math.round((result.newestDist.mtimeMs - result.newestSrc.mtimeMs) / 1000);
    return `dist/ is up to date (built ${ageSec}s after the newest source file).`;
  }
  const fix = 'Run `pnpm --filter @eventseva/backend build` and start again.';
  if (result.reason === 'no-dist') return `dist/ does not exist — the backend has never been built here.\n${fix}`;
  if (result.reason === 'empty-dist') return `dist/ exists but holds no .js — the last build did not finish.\n${fix}`;
  const src = relative(BACKEND_DIR, result.newestSrc!.file);
  const dist = relative(BACKEND_DIR, result.newestDist!.file);
  const behindSec = Math.round((result.newestSrc!.mtimeMs - result.newestDist!.mtimeMs) / 1000);
  return [
    `dist/ is STALE: it was compiled ${behindSec}s (${(behindSec / 86400).toFixed(1)} days) before the newest source change.`,
    `  newest source: ${src} (${new Date(result.newestSrc!.mtimeMs).toISOString()})`,
    `  newest output: ${dist} (${new Date(result.newestDist!.mtimeMs).toISOString()})`,
    '',
    'Starting now would serve code that does not match this checkout — including, possibly, an',
    'authorization guard that exists in src and not in dist.',
    fix,
  ].join('\n');
}

if (require.main === module) {
  const result = checkFreshness();
  console[result.ok ? 'log' : 'error'](explain(result));
  if (!result.ok) process.exit(1);
}
