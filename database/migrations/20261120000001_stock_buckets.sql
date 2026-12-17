-- migrate:up
-- Phase C — advanced inventory. A vendor's stock is five numbers, not two, and every change to it
-- has to be answerable afterwards: what it was, what moved, what it became, who did it and why.

-- ---------- 1. the two buckets that were one ----------
--
-- Until now `repair_qty` was one bucket for everything out of use, and its own comment admitted it:
-- "damaged, being repaired or cleaned". Those are different business facts. A chair that is broken
-- may never come back and may be written off; a chair being washed returns tomorrow. A vendor who
-- cannot tell them apart cannot decide what to buy.
--
-- So the bucket splits in two and `repair_qty` becomes a *generated* column holding their sum. The
-- booking engine counts usable stock as `total_qty - repair_qty` in several places (engine.service,
-- reservations.poolTotal, the customer catalogue, the p0 invariants); every one of those reads keeps
-- working unchanged, because the number it reads still means exactly what it meant. Only the two
-- places that *wrote* the column have to change — a vendor's edit and a verified return — and they
-- now have to say which bucket they meant.

ALTER TABLE inventory_items
  ADD COLUMN damaged_qty     integer NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  ADD COLUMN maintenance_qty integer NOT NULL DEFAULT 0 CHECK (maintenance_qty >= 0);

-- Everything already out of use got there through damage: returns put damaged units in it, and a
-- vendor editing the field meant "broken". Calling any of it maintenance would invent an optimism
-- the data cannot support, so it all becomes damaged and the vendor moves across what is only dirty.
UPDATE inventory_items SET damaged_qty = repair_qty WHERE repair_qty > 0;

ALTER TABLE inventory_items DROP COLUMN repair_qty;  -- takes its CHECK (repair_qty <= total_qty) with it
ALTER TABLE inventory_items
  ADD COLUMN repair_qty integer GENERATED ALWAYS AS (damaged_qty + maintenance_qty) STORED,
  -- It is the sum of two NOT NULL columns and so can never be null, but `total_qty - repair_qty`
  -- appears in four places that would silently answer NULL rather than refuse if it ever were.
  ALTER COLUMN repair_qty SET NOT NULL,
  -- The invariant, held by the database rather than by whoever wrote the last UPDATE:
  -- total = available + booked + damaged + maintenance, and available + booked >= 0.
  ADD CONSTRAINT inventory_items_out_of_use_check CHECK (damaged_qty + maintenance_qty <= total_qty);

COMMENT ON COLUMN inventory_items.damaged_qty IS 'Units broken and not bookable: waiting to be repaired or written off';
COMMENT ON COLUMN inventory_items.maintenance_qty IS 'Units out for cleaning or servicing and expected back; not bookable';
COMMENT ON COLUMN inventory_items.repair_qty IS 'Units out of use (damaged + maintenance), never bookable. Generated: write to the two columns it sums';

-- ---------- 2. the ledger learns to say what it was and what it became ----------
--
-- A row used to say "damaged, 3". It could not answer "three out of how many?", so a stock figure
-- that looked wrong could not be traced to the movement that made it wrong. Now each row carries the
-- bucket it moved and that bucket's value either side of the move.
--
-- `bucket` is NULL for `dispatch` and `return`: those move units physically without changing any
-- bucket — stock out on a trip is accounted for by the booking's capacity_holds row, and counting it
-- in a bucket as well would be the duplicate deduction this phase exists to prevent.
--
-- Nullable rather than NOT NULL because rows written before this migration genuinely do not know
-- their before and after, and inventing one would be worse than admitting it.
ALTER TABLE inventory_movements
  ADD COLUMN bucket   text CHECK (bucket IN ('total', 'damaged', 'maintenance')),
  ADD COLUMN prev_qty integer CHECK (prev_qty >= 0),
  ADD COLUMN new_qty  integer CHECK (new_qty >= 0),
  ADD CONSTRAINT inventory_movements_prev_new_check CHECK (
    (prev_qty IS NULL) = (new_qty IS NULL)
    AND (prev_qty IS NULL OR bucket IS NOT NULL)
    -- What moved has to be the difference it made. A row claiming 50 → 47 of a 2-unit move is
    -- refused outright rather than stored and believed later.
    AND (prev_qty IS NULL OR abs(new_qty - prev_qty) = qty)
  );

COMMENT ON COLUMN inventory_movements.bucket IS 'Which stock number moved: total, damaged or maintenance. NULL for dispatch/return, which move units without changing a bucket';
COMMENT ON COLUMN inventory_movements.prev_qty IS 'That bucket before the movement (NULL on rows written before 2026-11-20)';
COMMENT ON COLUMN inventory_movements.new_qty IS 'That bucket after the movement; always prev_qty ± qty';
COMMENT ON COLUMN inventory_movements.note IS 'Why it moved, in the vendor''s words; required for a manual adjustment';

-- Four more things that can happen to stock, so the ledger can name them instead of filing a wash
-- under "damaged". `serviced` is the way back from maintenance as `repaired` is the way back from
-- damage; `initial` marks the opening count; `adjusted` is a correction after a physical stocktake.
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_kind_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_kind_check
  CHECK (kind IN ('dispatch', 'return', 'damaged', 'missing', 'repaired', 'written_off', 'added', 'removed',
                  'initial', 'maintenance', 'serviced', 'adjusted'));
COMMENT ON TABLE inventory_movements IS 'Every physical change to rental stock — opening count, additions, removals, damage, repair, maintenance, service, write-off, dispatch and return — with the bucket it moved and that bucket either side. Reservations and releases are not duplicated here: capacity_holds already records them';

-- ---------- 3. a release leaves a time behind ----------
--
-- capacity_holds is already the reservation ledger: one row per booking per pool, moving
-- hold → active → released / expired, never overwritten. It records when a hold was *made*
-- (created_at) but not when it ended, so a stock history could show a customer taking 20 chairs and
-- never giving them back. One column closes that, and the engine keeps its single source of truth.
ALTER TABLE capacity_holds ADD COLUMN released_at timestamptz;
UPDATE capacity_holds SET released_at = created_at WHERE status IN ('released', 'expired');
COMMENT ON COLUMN capacity_holds.released_at IS 'When this hold stopped blocking the pool. Backfilled to created_at for holds released before 2026-11-20, so an old row does not claim to be live';

-- The stock history for one item reads both tables newest-first and pages through them.
CREATE INDEX capacity_holds_pool_recent_idx ON capacity_holds (pool_key, created_at DESC);

-- A vendor-wide dashboard over 2000 items should not read the ones that are fine.
CREATE INDEX inventory_items_attention_idx ON inventory_items (vendor_id)
  WHERE deleted_at IS NULL AND (damaged_qty > 0 OR maintenance_qty > 0 OR condition = 'needs_repair');

-- migrate:down
DROP INDEX IF EXISTS inventory_items_attention_idx;
DROP INDEX IF EXISTS capacity_holds_pool_recent_idx;
ALTER TABLE capacity_holds DROP COLUMN IF EXISTS released_at;
DELETE FROM inventory_movements WHERE kind IN ('initial', 'maintenance', 'serviced', 'adjusted');
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_kind_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_kind_check
  CHECK (kind IN ('dispatch', 'return', 'damaged', 'missing', 'repaired', 'written_off', 'added', 'removed'));
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_prev_new_check,
  DROP COLUMN new_qty, DROP COLUMN prev_qty, DROP COLUMN bucket;
COMMENT ON TABLE inventory_movements IS 'Every change to rental stock: dispatch, return, damage, missing, repair, write-off';
COMMENT ON COLUMN inventory_movements.note IS NULL;
ALTER TABLE inventory_items DROP CONSTRAINT inventory_items_out_of_use_check;
ALTER TABLE inventory_items DROP COLUMN repair_qty;
ALTER TABLE inventory_items ADD COLUMN repair_qty integer NOT NULL DEFAULT 0 CHECK (repair_qty >= 0);
UPDATE inventory_items SET repair_qty = damaged_qty + maintenance_qty;
ALTER TABLE inventory_items ADD CONSTRAINT inventory_items_repair_qty_check1 CHECK (repair_qty <= total_qty);
COMMENT ON COLUMN inventory_items.repair_qty IS 'Units out of use (damaged, being repaired or cleaned); not bookable';
ALTER TABLE inventory_items DROP COLUMN maintenance_qty, DROP COLUMN damaged_qty;
