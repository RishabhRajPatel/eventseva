-- migrate:up
-- Renting by the hour.
--
-- **What was already right, and is not being changed.** The rental model in this codebase is
-- already a rental model, not a replacement one, and this migration deliberately leaves all of it
-- alone:
--
--   * `capacity_holds.period` is a `tstzrange`, so stock is held for the **exact interval** a
--     booking occupies — hour-precise, never rounded to a day. A four-hour booking already holds
--     chairs for four hours and frees them afterwards.
--   * `occupyFrom`/`occupyUntil` already widen that interval by the setup, dismantle and buffer
--     minutes, which is the pickup-and-return window.
--   * `until_returned` keeps a dispatched hold blocking *past* its period until the return is
--     verified, so a late return really does collide with the next booking.
--   * Renting never reduces stock: a pool's size is `total_qty - repair_qty`, and `repair_qty` is
--     the generated sum of `damaged_qty + maintenance_qty`. Units come back by being counted back.
--   * Every stock correction already needs a reason and leaves an append-only ledger row.
--
-- **What was missing.** Pricing could not express an hourly rate. `rent_per` was `booking | day`
-- and the rental handler computed `days = max(1, ceil(hours / 24))`, so a four-hour booking was
-- *held* for four hours and *charged* for a whole day. For a mandap that goes up at six and comes
-- down at eleven that is simply the wrong price, and no amount of work in the availability engine
-- fixes it, because availability was never the thing that was wrong.
--
-- So this migration adds one pricing mode and the duration limits that go with it. Three rules:
--
--   1. **Nothing existing moves.** Every row keeps the `rent_per` it has. `min_hours`/`max_hours`
--      are NULL on every existing item and are read only when `rent_per = 'hour'`, so a `day` item
--      behaves exactly as it did.
--   2. **Hours and days are separate limits, not one converted into the other.** "At least four
--      hours" and "at least one day" are different sentences, and a vendor who has said one must
--      not have the other inferred for them. `min_days`/`max_days` stay as they are and go on
--      governing day and per-booking items.
--   3. **An hourly item still cannot be rented for a negative or absurd span.** The ceiling is 720
--      hours — thirty days — which is above any real hourly hire and below the point where an
--      hourly price stops meaning anything.
ALTER TABLE inventory_items DROP CONSTRAINT inventory_items_rent_per_check;
ALTER TABLE inventory_items
  ADD CONSTRAINT inventory_items_rent_per_check CHECK (rent_per IN ('booking', 'day', 'hour'));

ALTER TABLE inventory_items
  ADD COLUMN min_hours integer,
  ADD COLUMN max_hours integer;

ALTER TABLE inventory_items
  ADD CONSTRAINT inventory_items_min_hours_check CHECK (min_hours IS NULL OR (min_hours >= 1 AND min_hours <= 720)),
  ADD CONSTRAINT inventory_items_max_hours_check CHECK (max_hours IS NULL OR (max_hours >= 1 AND max_hours <= 720)),
  ADD CONSTRAINT inventory_items_hours_check CHECK (max_hours IS NULL OR min_hours IS NULL OR max_hours >= min_hours),
  -- Hour limits describe an hourly rate and nothing else. Carrying them on a day-priced item would
  -- leave two duration rules on one row with nothing saying which the engine obeys.
  ADD CONSTRAINT inventory_items_hours_only_hourly
    CHECK (rent_per = 'hour' OR (min_hours IS NULL AND max_hours IS NULL));

COMMENT ON COLUMN inventory_items.rent_per IS
  'How the rent is counted: per booking (a flat hire), per day, or per hour. Days and hours are both rounded up — a part day is a day, a part hour is an hour.';
COMMENT ON COLUMN inventory_items.min_hours IS 'Shortest hire in hours, for rent_per = hour only. NULL means one hour.';
COMMENT ON COLUMN inventory_items.max_hours IS 'Longest hire in hours, for rent_per = hour only. NULL means no ceiling beyond the booking rules.';

-- migrate:down
ALTER TABLE inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_hours_only_hourly,
  DROP CONSTRAINT IF EXISTS inventory_items_hours_check,
  DROP CONSTRAINT IF EXISTS inventory_items_max_hours_check,
  DROP CONSTRAINT IF EXISTS inventory_items_min_hours_check;
ALTER TABLE inventory_items DROP COLUMN IF EXISTS max_hours, DROP COLUMN IF EXISTS min_hours;
UPDATE inventory_items SET rent_per = 'day' WHERE rent_per = 'hour';
ALTER TABLE inventory_items DROP CONSTRAINT inventory_items_rent_per_check;
ALTER TABLE inventory_items
  ADD CONSTRAINT inventory_items_rent_per_check CHECK (rent_per IN ('booking', 'day'));
