-- migrate:up
-- Who looked at a vendor's profile. The first half of vendor analytics: bookings, earnings and
-- enquiries are already countable from `bookings`, `payouts` and `conversations`, but nothing has
-- ever recorded a view, so a vendor could see what they sold and never what they were shown for.
--
-- One row per vendor, per day, per viewer, which answers both questions a vendor actually asks:
-- how many *people* looked (the row count) and how many *times* they looked (sum of `hits`). A
-- plain append-only log would answer the second and make the first a guess, and would grow with
-- every page refresh.
--
-- `viewer_hash` is a keyed hash of who was looking — the signed-in user, or the caller's address
-- and browser — salted with the day. It is not reversible, and because the salt changes at
-- midnight IST the same person on two days is two unrelated hashes: this counts visitors, and
-- cannot be turned round into where one person has been.
-- The foreign key is what makes a removed vendor take their views with them. It also means each
-- view takes FOR KEY SHARE on the vendor row, which conflicts with `BookingsService.block()`'s FOR
-- UPDATE — harmless, because this is one upsert in its own transaction holding that lock for
-- microseconds, and because views never take a second lock afterwards and so cannot deadlock.
CREATE TABLE vendor_views (
  vendor_id    uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  viewed_on    date NOT NULL,
  viewer_hash  bytea NOT NULL,
  hits         integer NOT NULL DEFAULT 1 CHECK (hits > 0),
  first_at     timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vendor_id, viewed_on, viewer_hash)
);

-- The vendor's own report reads one vendor over a date range; the sweep deletes by date alone.
CREATE INDEX vendor_views_by_day ON vendor_views (viewed_on);

COMMENT ON TABLE vendor_views IS 'Profile views, one row per vendor/day/viewer: row count is people, sum(hits) is views. Swept after 400 days.';
COMMENT ON COLUMN vendor_views.viewer_hash IS 'Keyed, day-salted hash of the signed-in user or the caller address and browser. Not reversible and not comparable across days.';
COMMENT ON COLUMN vendor_views.hits IS 'How many times that viewer opened the profile that day.';

-- migrate:down
DROP TABLE vendor_views;
