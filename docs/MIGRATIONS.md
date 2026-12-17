# Database migrations

Migrations live in `database/migrations/`, one SQL file each, named `<timestamp>_<what>.sql`. They
use dbmate's format and dbmate's `schema_migrations` table, so dbmate can take the job over later
without rewriting anything.

```sql
-- migrate:up
ALTER TABLE bookings ADD COLUMN note text;

-- migrate:down
ALTER TABLE bookings DROP COLUMN note;
```

## How they run

`pnpm migrate` (which the API runs on every start, before listening):

1. takes a PostgreSQL **advisory lock**, so several API containers starting together queue rather
   than collide;
2. creates `schema_migrations` if it does not exist;
3. applies every file whose version is not already recorded, in filename order, **each inside its
   own transaction**;
4. records the version in the same transaction.

So a migration either fully applies and is recorded, or does neither. If one fails, the API does not
start and `docker compose logs api` names the file and the error.

## Writing one safely

The rule that matters: **a migration must be safe to run while the old code is still serving.**
During a deploy, old and new containers overlap.

Safe on a live database:

- adding a table, a nullable column, or an index built `CONCURRENTLY`;
- adding a column **with** a default (PostgreSQL 11+ does not rewrite the table);
- adding a constraint as `NOT VALID`, then `VALIDATE CONSTRAINT` in a later migration.

Needs care:

- **dropping or renaming a column or table.** The old code still selects it. Do it in two deploys:
  first ship code that no longer uses it, then drop it.
- **`NOT NULL` on an existing column.** Backfill first, in its own migration, then add the
  constraint.
- **anything that rewrites a large table** (`ALTER TYPE`, most `USING` clauses). It takes an
  `ACCESS EXCLUSIVE` lock and the site stops until it finishes.

Always write the `-- migrate:down` section, even though it is never run automatically. It is the
only record of how to reverse the change at 2am.

## Before a release that adds migrations

- [ ] Take a backup (`docs/BACKUP_RECOVERY.md`). This is the point of no return.
- [ ] Run the migration against a **restore of production** on a spare machine and time it.
      A migration that takes 40 seconds on your laptop may take 40 minutes on real data.
- [ ] Check `pnpm db:docs` is up to date — CI fails otherwise.

## Reversing one

There is no `migrate:down` command, on purpose: an automatic rollback of a schema change is how data
gets lost quietly. To reverse one by hand:

```bash
# 1. Back up first.
docker compose exec -T db pg_dump -U eventseva -Fc eventseva > /backups/before-rollback.dump

# 2. Run the down section yourself, having read it.
docker compose exec -T db psql -U eventseva -d eventseva

# 3. Remove the record, so the migrator does not think it is still applied.
DELETE FROM schema_migrations WHERE version = '20261107000003';
```

If the schema change is already carrying data you cannot afford to lose, restore from the backup
instead of unpicking it.

## Checking what is applied

```bash
docker compose exec -T db psql -U eventseva -d eventseva -c \
  "SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 10"
```
