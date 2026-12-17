-- migrate:up
-- Phase F — the vendor's financial dashboard: income, revenue, pending payments, refunds, expenses,
-- profit.
--
-- The audit first. Almost every number this phase has to show already exists somewhere, and the
-- point of reading them all before writing anything is that none of them get built a second time:
--
--   * `bookings.amount_paise / tax_paise / advance_paise / commission_paise / refund_paise` — the
--     price of a job, the GST on it, what was taken up front, EventSeva's cut, and what went back.
--   * `booking_charges` (accepted / resolved) — extra money earned after the job: late return, extra
--     km, damage kept from a deposit.
--   * `payouts` — what EventSeva owes for a finished booking, and whether it has gone out yet.
--   * `commission_dues` — commission the vendor owes back on **cash** bookings.
--   * `cash_receipts` — cash the vendor took in hand, and gave back.
--   * `refunds` — the outbound queue (it also carries deposit returns, which are not a loss of
--     income; `bookings.refund_paise` is the one that counts, and that is the one this phase reads).
--   * `featured_purchases` — what the vendor has spent on promotion.
--   * `damage_reports.actual_cost_paise` — what a repair actually cost them (Phase E).
--
-- So revenue is already knowable, and this migration does not touch a single one of those tables.
-- Phase 3's money is read, never written.
--
-- What is genuinely missing is the other half of a profit figure. Everything above is money moving
-- between the customer, EventSeva and the vendor. **Nothing anywhere records money the vendor spends
-- running their own business** — the labour on a wedding, the diesel to get the tents there, the
-- rent on the godown. Without it "profit" cannot be computed at all, only "payout", which is what
-- the existing earnings page already shows and is not the same thing.
--
-- Hence exactly one new table.

-- ---------- the vendor's own spending ----------
--
-- Deliberately only what the vendor pays out of their own pocket. Three costs that are also
-- expenses — EventSeva's commission, promotion spend, and the cost of repairing damaged stock —
-- already have rows of their own in the tables listed above, and the P&L derives them from there at
-- read time. Copying them in here would mean a sync job, and a sync job means the day it falls
-- behind the vendor's profit is quietly wrong. A derived number cannot drift from its source.
CREATE TABLE vendor_expenses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id     uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,

  category      text NOT NULL CHECK (category IN (
                  'staff', 'delivery', 'transport', 'fuel', 'rent', 'utilities', 'purchase',
                  'repair', 'maintenance', 'marketing', 'food', 'packaging', 'tax', 'other')),
  amount_paise  integer NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 100000000),
  -- The day the money left, which is not the day it was typed in. A vendor entering last week's
  -- diesel on Friday must still see it in last week's profit.
  spent_on      date NOT NULL,
  payee         text CHECK (payee IS NULL OR length(btrim(payee)) BETWEEN 1 AND 120),
  note          text CHECK (note IS NULL OR length(note) <= 300),
  payment_method text NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'upi', 'bank', 'card', 'other')),

  -- Job costing: the diesel burned getting *this* booking's tents to *that* venue. Optional, because
  -- godown rent belongs to no single job. A trigger below keeps it to the vendor's own bookings.
  booking_id    uuid REFERENCES bookings(id) ON DELETE SET NULL,

  -- The bill, if they photographed it. A Cloudinary public_id in the vendor's own folder, the same
  -- way Phase E stores damage photos — not a `media` row, because `media` is the public gallery and
  -- goes through admin review. A receipt is private and is never shown to anyone else.
  receipt_photo_id text CHECK (receipt_photo_id IS NULL OR length(receipt_photo_id) <= 255),

  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Why this one is editable when Phase E's evidence is append-only: a damage report is an argument
-- between two parties and its history is the thing that settles it. An expense has no counterparty.
-- It is the vendor's own book, read by nobody else, and a vendor who typed 5000 instead of 500 must
-- be able to simply fix it. Locking it down would buy no one anything and cost them a correct total.
COMMENT ON TABLE vendor_expenses IS 'Money a vendor spent running their business, entered by them. The only part of their P&L that is not derivable from bookings, payouts, commission and damage';
COMMENT ON COLUMN vendor_expenses.spent_on IS 'The day the money left, not the day the row was created; the P&L is keyed on this';
COMMENT ON COLUMN vendor_expenses.booking_id IS 'Optional job costing. Null for a cost that belongs to no single booking, like rent';
COMMENT ON COLUMN vendor_expenses.receipt_photo_id IS 'Cloudinary public_id inside this vendor''s own folder; private to them';

-- The P&L reads one vendor over one date range, newest first, and nothing else.
CREATE INDEX vendor_expenses_vendor_idx ON vendor_expenses (vendor_id, spent_on DESC, id);
-- "What did this job cost me" — only the rows that answer it.
CREATE INDEX vendor_expenses_booking_idx ON vendor_expenses (booking_id) WHERE booking_id IS NOT NULL;

-- An expense may only be pinned to a booking the vendor actually has. A CHECK cannot look at another
-- table, and a composite foreign key would mean a new unique index on `bookings` — a write-hot table
-- this phase has no business touching. A trigger costs nothing on a table written a few times a day.
CREATE OR REPLACE FUNCTION vendor_expenses_booking_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.booking_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = NEW.booking_id AND b.vendor_id = NEW.vendor_id) THEN
    RAISE EXCEPTION 'expense % cannot be attached to booking %, which is not this vendor''s', NEW.id, NEW.booking_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vendor_expenses_booking_owner
  BEFORE INSERT OR UPDATE OF booking_id, vendor_id ON vendor_expenses
  FOR EACH ROW EXECUTE FUNCTION vendor_expenses_booking_owner();

-- ---------- the part that makes "immutable financial records" true ----------
--
-- The book itself stays correctable, for the reason above. What must not be erasable is the
-- *record* of what it has said: an expense that was ₹5,000 last Tuesday, is ₹500 today and was
-- deleted on Friday has to leave all three facts behind, or a profit figure can be rewritten after
-- the fact with nothing to show for it.
--
-- So every write to the book writes a row here, and this table cannot be changed or deleted from —
-- enforced by a trigger, not by a promise in a service, because a service is one UPDATE away from
-- breaking it and the first time anyone did the row would simply change and nothing would say so.
--
-- Deliberately **no foreign key to `vendor_expenses`**: deleting an expense must not take its own
-- history with it. That is the entire point of keeping it.
CREATE TABLE vendor_expense_events (
  id          bigserial PRIMARY KEY,
  expense_id  uuid NOT NULL,
  vendor_id   uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (event IN ('recorded', 'changed', 'removed')),
  actor_id    uuid,
  -- The row as it stood after the change — and, on a removal, as it stood before it.
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE vendor_expense_events IS 'Every write to a vendor''s expense book, in order. Append-only, enforced by a trigger; survives the deletion of the expense itself';

CREATE INDEX vendor_expense_events_vendor_idx ON vendor_expense_events (vendor_id, id DESC);
CREATE INDEX vendor_expense_events_expense_idx ON vendor_expense_events (expense_id, id);

CREATE OR REPLACE FUNCTION vendor_finance_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER vendor_expense_events_append_only
  BEFORE UPDATE OR DELETE ON vendor_expense_events
  FOR EACH ROW EXECUTE FUNCTION vendor_finance_append_only();

-- ---------- indexes the P&L needs on tables it only reads ----------
--
-- Additive only: no column, constraint or row of Phase 3's money changes here.

-- Repair spend over a range. The Phase E index carries only repairs still in flight
-- (`repair_status IN ('requested','in_progress')`), so a finished one — the only kind that has cost
-- anything yet — is not in any index at all.
CREATE INDEX damage_reports_repaired_idx ON damage_reports (vendor_id, repaired_at)
  WHERE repair_status = 'repaired';

-- Promotion spend over a range. `featured_purchases_vendor_id_created_at_idx` is keyed on when the
-- order was *created*; an unpaid order that is never paid would sit inside the range and contribute
-- nothing, and a paid one is dated by `paid_at`.
CREATE INDEX featured_purchases_vendor_paid_idx ON featured_purchases (vendor_id, paid_at)
  WHERE status = 'paid';

-- Extra charges earned, read per booking across a vendor's whole range. `booking_charges_booking_idx`
-- is keyed on booking alone, so the money that was actually agreed cannot be found without reading
-- every charge the vendor has ever raised, including the ones nobody accepted.
CREATE INDEX booking_charges_agreed_idx ON booking_charges (booking_id)
  WHERE status IN ('accepted', 'resolved');

-- The transaction ledger reads a vendor's payouts and cash in date order, which neither existing
-- index serves: `payouts_vendor_id_idx` is keyed on when a payout is *released*, not when it was
-- raised, and `cash_receipts_booking_idx` can only be reached one booking at a time.
CREATE INDEX payouts_vendor_created_idx ON payouts (vendor_id, created_at DESC);
CREATE INDEX cash_receipts_created_idx ON cash_receipts (created_at DESC);

-- migrate:down
DROP INDEX IF EXISTS cash_receipts_created_idx;
DROP INDEX IF EXISTS payouts_vendor_created_idx;
DROP INDEX IF EXISTS booking_charges_agreed_idx;
DROP INDEX IF EXISTS featured_purchases_vendor_paid_idx;
DROP INDEX IF EXISTS damage_reports_repaired_idx;
DROP TRIGGER IF EXISTS vendor_expense_events_append_only ON vendor_expense_events;
DROP TABLE IF EXISTS vendor_expense_events;
DROP FUNCTION IF EXISTS vendor_finance_append_only();
DROP TRIGGER IF EXISTS vendor_expenses_booking_owner ON vendor_expenses;
DROP FUNCTION IF EXISTS vendor_expenses_booking_owner();
DROP TABLE IF EXISTS vendor_expenses;
