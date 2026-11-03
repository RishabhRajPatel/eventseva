# Backup and recovery

The database is the only thing on the server worth backing up — photos, videos and documents live in
Cloudinary. Two things must survive together, and they live in different places:

1. **the database dump**, and
2. **`BANK_DETAILS_KEY`**, which is in the password manager.

Without the key, vendor bank account numbers and admin 2FA secrets in the restored dump cannot be
read. A backup without the key is a partial backup.

## Taking backups

Nightly, keeping 14 days (`crontab -e`):

```
0 2 * * * cd /path/to/eventseva && docker compose exec -T db pg_dump -U eventseva -Fc eventseva > /backups/eventseva-$(date +\%F).dump && find /backups -name 'eventseva-*.dump' -mtime +14 -delete
```

`-Fc` is the custom format: compressed, and `pg_restore` can take parts of it selectively.

**Copy `/backups` off the machine.** A backup on the same disk as the database does not survive the
thing most likely to destroy the database. Any of: a second server, S3-compatible storage, or
rsync to an office machine.

## Testing a restore — monthly, and before launch

A backup nobody has restored is a hope, not a backup. This takes two minutes:

```bash
docker compose exec -T db psql -U eventseva -d postgres -c "CREATE DATABASE restore_test"
docker compose exec -T db pg_restore -U eventseva -d restore_test < /backups/eventseva-2026-11-03.dump

# Does it actually have the data?
docker compose exec -T db psql -U eventseva -d restore_test -c \
  "SELECT (SELECT count(*) FROM bookings) AS bookings, (SELECT count(*) FROM vendors) AS vendors, (SELECT count(*) FROM schema_migrations) AS migrations"

docker compose exec -T db psql -U eventseva -d postgres -c "DROP DATABASE restore_test"
```

Check the counts look like production, and that `schema_migrations` came back — without it, the
restored database cannot be migrated forward by a later deploy.

This exact round trip is run as an automated check in the QA harness (`p6-infra.mjs`), which
restored 59 tables and all 34 migration rows on 3 November 2026.

## Recovering for real

**The database is corrupt or the server is lost.**

1. Stop the API so nothing writes while you work: `docker compose stop api admin web`.
2. Bring up PostgreSQL on the new machine (`docker compose up -d db`).
3. Restore into the real database name:
   ```bash
   docker compose exec -T db dropdb -U eventseva --if-exists eventseva
   docker compose exec -T db createdb -U eventseva eventseva
   docker compose exec -T db pg_restore -U eventseva -d eventseva < /backups/<newest>.dump
   ```
4. Put the **same** `BANK_DETAILS_KEY`, `JWT_SECRET` and `OTP_PEPPER` into `apps/backend/.env`.
   A different `JWT_SECRET` logs everyone out (survivable); a different `BANK_DETAILS_KEY` makes
   bank details and admin 2FA unreadable (not survivable).
5. `docker compose up -d --build`. Migrations run on start and bring the schema forward if the dump
   is older than the code.
6. Check: `/health` returns ok, an admin can log in with their authenticator, one vendor's bank
   account can be read in Admin → Payouts with a step-up code. That last one proves the key is right.

**Someone deleted rows by mistake.** Restore the dump into `restore_test` as above, and copy just
what is needed across with `pg_dump --table` or a hand-written `INSERT ... SELECT` over a
`postgres_fdw`/dblink connection. Do not restore the whole database over live data to recover a
handful of rows.

## What is not backed up

- **Cloudinary media.** Cloudinary keeps it; if the account is lost, the media is lost. Exporting it
  is a separate job if you decide you need one.
- **Razorpay records.** They are Razorpay's and remain in their dashboard.
- **Local uploads.** `MEDIA_STORAGE=local` writes to a container's disk and is refused in
  production for exactly this reason.

## Recovery expectations

| | |
|---|---|
| Worst-case data loss | up to 24 hours (nightly dumps) |
| Time to restore onto a working machine | ~15 minutes for a database this size |
| Time to rebuild a lost server from scratch | a few hours, dominated by DNS and certificates |

If 24 hours of loss is too much once there is real money flowing, move to continuous archiving
(`wal-g` or a managed PostgreSQL with point-in-time recovery). That is a change of hosting, not a
change of application code.
