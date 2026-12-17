import { execFileSync } from 'node:child_process';
import { buildDocs, PG_DUMP, readIfExists, SCHEMA_FILE, TABLES_FILE } from '../scripts/db-docs';

// The same command `buildDocs` will use, so setting PG_DUMP to reach a container makes these run
// rather than quietly skipping while the thing they check is right there.
const hasPgDump = (() => {
  try {
    execFileSync(PG_DUMP[0], [...PG_DUMP.slice(1), '--version']);
    return true;
  } catch {
    return false;
  }
})();

/**
 * What the file says, not how its lines end.
 *
 * `pg_dump` always emits LF, but a Windows checkout with `core.autocrlf=true` — git's default
 * there — has these files on disk with CRLF. Comparing the bytes made every line differ and the
 * whole suite fail on a machine where nothing was actually out of date, which is the worst kind of
 * red: it says "the docs are stale" when they are not. The question this test asks is whether the
 * committed docs match the migrations, and that question has no opinion about line endings.
 */
const sameText = (a: string, b: string) => expect(a.replace(/\r\n/g, '\n')).toBe(b.replace(/\r\n/g, '\n'));

// database/schema.sql and database/tables.md must match the migrations. If this fails, run
// `pnpm --filter @eventseva/backend db:docs` and commit the result.
(hasPgDump ? describe : describe.skip)('database docs', () => {
  it('schema.sql and tables.md are up to date with the migrations', async () => {
    const { schema, tables } = await buildDocs();
    sameText(readIfExists(SCHEMA_FILE), schema);
    sameText(readIfExists(TABLES_FILE), tables);
  }, 60_000);

  it('every table has a description', async () => {
    const { tables } = await buildDocs();
    expect(tables).not.toContain('_No description yet._');
  }, 60_000);
});
