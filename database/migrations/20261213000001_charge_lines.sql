-- migrate:up
-- Phase E, finishing the piece the phase report called "the two charge paths, unreconciled".
--
-- There are two ways a customer gets billed for a broken or missing item, and until now neither
-- knew about the other:
--
--   1. **The counted return.** `FulfilmentService.recordReturn` counts 15 back, 3 broken, 2 short
--      and bills the line at the rates agreed in the booking.
--   2. **The damage report.** A vendor opens a report on the same line and asks for a charge.
--
-- The same three broken chairs could therefore be billed twice, each charge looking perfectly
-- ordinary on its own. Worse, re-counting a return `DELETE`d every proposed charge on the
-- booking — including one a report had raised — and `damage_reports.charge_id` is
-- `ON DELETE SET NULL`, so the report quietly lost its money with nothing in its history saying
-- so.
--
-- Reconciling them needs one fact neither path recorded: **which line a charge is for.**
-- `booking_charges` carried the item's name inside a sentence and nothing else, so "has this line
-- already been billed?" could only be answered by parsing English. This migration adds the column
-- that makes the question answerable, and the services then enforce one rule on both paths:
--
--   > The agreed rate times the counted quantity is the ceiling **for the line**, not for each
--   > path separately.
--
-- Rows written before today keep `booking_line_id IS NULL`. They are not back-filled: the only
-- thing to match on is a description built for a human, and a wrong guess here is a charge
-- attributed to the wrong item. A NULL means "written before the line was recorded", and both
-- services treat it as covering nothing — the pre-existing behaviour, unchanged.
ALTER TABLE booking_charges
  ADD COLUMN booking_line_id uuid REFERENCES booking_lines(id) ON DELETE SET NULL;

COMMENT ON COLUMN booking_charges.booking_line_id IS
  'The booking line this charge is for. NULL on rows written before 2026-12-13, which no reconciliation counts.';

-- Both the counted return and a damage report ask the same question of this index: what is already
-- charged, live, against this line?
CREATE INDEX booking_charges_line_idx ON booking_charges (booking_line_id)
  WHERE booking_line_id IS NOT NULL;

-- migrate:down
DROP INDEX IF EXISTS booking_charges_line_idx;
ALTER TABLE booking_charges DROP COLUMN IF EXISTS booking_line_id;
