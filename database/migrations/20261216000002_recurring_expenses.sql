-- migrate:up
-- Costs that come round every month, written down once.
--
-- Phase F recorded the gap in four words: "godown rent is typed in every month". A vendor with a
-- shed, a loan instalment and a phone bill types the same three rows twelve times a year, and the
-- month they forget is the month their profit is wrong in the flattering direction.
--
-- **A schedule, not a copy of an expense.** This table holds the *instruction* — ₹8,000 of rent on
-- the 5th — and the sweep writes an ordinary `vendor_expenses` row from it each month. Everything
-- downstream (the P&L, the ledger, the export, the append-only history) therefore needs no changes
-- at all and cannot tell a scheduled cost from a typed one, which is the point: a recurring expense
-- is not a different kind of money.
--
-- Three rules worth stating, because each is a thing that could have gone the other way:
--
--   1. **It never writes the future.** A row is created for a month only once that month's day has
--      arrived. Writing twelve rows in advance would put costs that have not happened into a
--      profit figure that is being read today.
--   2. **A missed month is missed, not back-filled.** If the sweep does not run for three weeks,
--      the rows it would have written appear with the dates they were due — `due_on` is computed
--      from the schedule, not from the clock — but it does not invent months from before the
--      schedule was created. A cost the vendor never agreed to is not theirs.
--   3. **The 31st of February does not exist.** `day_of_month` is clamped to the last day of a
--      short month, so a rent due on the 31st falls on the 28th in February rather than being
--      skipped for four months of the year.
--
-- The generated row points back here, so a vendor asking "why is this in my book?" has an answer,
-- and so the sweep can tell at a glance which months are already done.
CREATE TABLE vendor_recurring_expenses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id     uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,

  -- The same vocabulary as a typed expense: a scheduled cost is not a different kind of money.
  category      text NOT NULL CHECK (category IN (
                  'staff', 'delivery', 'transport', 'fuel', 'rent', 'utilities', 'purchase',
                  'repair', 'maintenance', 'marketing', 'food', 'packaging', 'tax', 'other')),
  amount_paise  integer NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 100000000),
  day_of_month  integer NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),

  payee         text CHECK (payee IS NULL OR length(btrim(payee)) BETWEEN 1 AND 120),
  note          text CHECK (note IS NULL OR length(note) <= 300),
  payment_method text NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'upi', 'bank', 'card', 'other')),

  -- When the schedule starts, and when it stops. `ends_on` NULL is "until the vendor says stop".
  starts_on     date NOT NULL,
  ends_on       date,
  is_active     boolean NOT NULL DEFAULT true,

  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT vendor_recurring_expenses_period CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

CREATE INDEX vendor_recurring_expenses_vendor_idx ON vendor_recurring_expenses (vendor_id) WHERE is_active;

COMMENT ON TABLE vendor_recurring_expenses IS
  'A cost that repeats monthly. The sweep writes an ordinary vendor_expenses row from it; nothing downstream can tell the two apart.';
COMMENT ON COLUMN vendor_recurring_expenses.day_of_month IS
  'Clamped to the last day of a short month, so the 31st falls on the 28th in February rather than being skipped.';

-- Which schedule produced a row, so "why is this in my book?" has an answer and the sweep can see
-- at a glance which months it has already written.
ALTER TABLE vendor_expenses
  ADD COLUMN recurring_id uuid REFERENCES vendor_recurring_expenses(id) ON DELETE SET NULL;

COMMENT ON COLUMN vendor_expenses.recurring_id IS
  'The schedule this row was written from, if any. NULL for a cost the vendor typed in themselves.';

-- One row per schedule per month, enforced rather than checked: two sweeps running at once, or a
-- sweep retried after a crash, both converge on a single rent for January.
-- `date_trunc(text, date)` resolves to the timestamptz form, which is STABLE because it depends on
-- the session time zone — an index expression has to be IMMUTABLE. Casting to `timestamp` first
-- picks the immutable overload, and the value is the same: a `date` carries no zone to lose.
CREATE UNIQUE INDEX vendor_expenses_recurring_month_idx
  ON vendor_expenses (recurring_id, date_trunc('month', spent_on::timestamp))
  WHERE recurring_id IS NOT NULL;

-- migrate:down
DROP INDEX IF EXISTS vendor_expenses_recurring_month_idx;
ALTER TABLE vendor_expenses DROP COLUMN IF EXISTS recurring_id;
DROP TABLE IF EXISTS vendor_recurring_expenses;
