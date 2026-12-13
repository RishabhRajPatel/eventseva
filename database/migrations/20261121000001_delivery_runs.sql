-- migrate:up
-- Phase D — delivery, dispatch and pickup.
--
-- What already existed, and is therefore not rebuilt here: the rental fulfilment steps
-- (prepare → load → dispatch → deliver → return → verify) with the stock arithmetic Phase C
-- tightened; `handover_codes`, which is already a hashed, expiring, attempt-limited, single-use,
-- server-verified customer OTP; `resources` (kind = 'driver'), already assignable to a car trip and
-- already held exclusively against double-booking; and `notifications`, already bilingual and
-- transaction-safe.
--
-- What was missing is the thing between a confirmed booking and the yard: **when** the lorry leaves,
-- **where** it is going, **who** is driving, and a status fine-grained enough to tell a customer
-- "it has left" apart from "it is at your gate".

-- ---------- 1. a driver can be a person who logs in, not only a row a vendor owns ----------
--
-- Until now a driver was a `resources` row with a name: enough to assign, not enough to hand a
-- phone to. Linking the row to a user is what lets a driver open the app, see the two stops they
-- are doing today and nothing else, and take the customer's code at the gate.
--
-- Nullable on purpose. A vendor who drives their own lorry, or who writes a driver down just to
-- keep the paperwork straight, never has to make that person an account; every run still works with
-- the vendor doing the confirming.
ALTER TABLE resources ADD COLUMN user_id uuid REFERENCES users(id);
CREATE UNIQUE INDEX resources_vendor_user ON resources (vendor_id, user_id) WHERE user_id IS NOT NULL;
-- A driver's own task list, straight from their login.
CREATE INDEX resources_user_idx ON resources (user_id) WHERE user_id IS NOT NULL;
COMMENT ON COLUMN resources.user_id IS 'For a driver or staff member who logs in: the account they use. NULL means the vendor records this person''s work on their behalf';

-- ---------- 2. the run: one trip out, or one trip back ----------

CREATE TABLE delivery_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id    uuid NOT NULL REFERENCES bookings(id),
  -- Denormalised from the booking so a vendor's whole schedule is one indexed read rather than a
  -- join across every booking they have ever taken.
  vendor_id     uuid NOT NULL REFERENCES vendors(id),
  kind          text NOT NULL CHECK (kind IN ('delivery', 'pickup')),
  status        text NOT NULL DEFAULT 'scheduled'
                  CHECK (status IN ('scheduled', 'assigned', 'dispatched', 'out_for_delivery', 'delivered', 'failed', 'cancelled')),

  -- When. A window, not an instant: nobody can promise 4:05 pm across Prayagraj traffic, and a
  -- window is what the customer is actually told.
  window_from   timestamptz NOT NULL,
  window_to     timestamptz NOT NULL,

  -- Where, copied rather than joined. The event's venue can be edited after the lorry is loaded,
  -- and the address the driver was given must not change under them.
  address       text NOT NULL CHECK (length(btrim(address)) BETWEEN 5 AND 300),
  landmark      text CHECK (landmark IS NULL OR length(landmark) <= 120),
  lat           numeric(9,6),
  lng           numeric(9,6),
  contact_name  text CHECK (contact_name IS NULL OR length(contact_name) <= 80),
  contact_phone text CHECK (contact_phone IS NULL OR contact_phone ~ '^[6-9][0-9]{9}$'),
  instructions  text CHECK (instructions IS NULL OR length(instructions) <= 1000),

  -- Who.
  driver_id     uuid REFERENCES resources(id),
  vehicle_id    uuid REFERENCES resources(id),
  staff_ids     uuid[] NOT NULL DEFAULT '{}',

  -- What happened, and when.
  assigned_at   timestamptz,
  dispatched_at timestamptz,
  started_at    timestamptz,
  completed_at  timestamptz,
  failure_reason text CHECK (failure_reason IS NULL OR length(failure_reason) BETWEEN 3 AND 500),
  -- A failed run is not edited into life again: a retry is a new row, and this says which try it is.
  attempt       integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 20),

  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT delivery_runs_window_check CHECK (window_to > window_from),
  CONSTRAINT delivery_runs_pin_check CHECK ((lat IS NULL) = (lng IS NULL)),
  -- A run that failed has to say why. "Failed" with no reason is the state a customer cannot be
  -- told anything useful about and a vendor cannot learn anything from.
  CONSTRAINT delivery_runs_failure_check CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  -- Status and timestamps cannot disagree: anything past 'assigned' has an assignment behind it,
  -- and a driver is what an assignment is.
  -- A trip that got as far as leaving had a driver. 'failed' is allowed without one because a run
  -- can die before anyone is put on it — the customer calls the function off the night before.
  CONSTRAINT delivery_runs_assigned_check CHECK (status IN ('scheduled', 'cancelled', 'failed') OR driver_id IS NOT NULL),
  CONSTRAINT delivery_runs_done_check CHECK ((status = 'delivered') = (completed_at IS NOT NULL))
);

-- **The duplicate-dispatch guard, held by the database rather than by a check in the service.**
-- One live delivery and one live pickup per booking. A second dispatch, a double assignment, two
-- vendors' screens both pressing "schedule" — all of them land on this index. A failed or cancelled
-- run steps out of the way so a retry is possible, which is why those two statuses are excluded.
CREATE UNIQUE INDEX delivery_runs_one_live ON delivery_runs (booking_id, kind) WHERE status NOT IN ('failed', 'cancelled');

-- The vendor's schedule for a day, and the driver's own list. Both are "what is still to do",
-- so both indexes carry only the rows that are.
CREATE INDEX delivery_runs_vendor_idx ON delivery_runs (vendor_id, window_from DESC);
CREATE INDEX delivery_runs_open_idx ON delivery_runs (vendor_id, window_from) WHERE status NOT IN ('delivered', 'failed', 'cancelled');
CREATE INDEX delivery_runs_driver_idx ON delivery_runs (driver_id, window_from) WHERE driver_id IS NOT NULL AND status NOT IN ('delivered', 'failed', 'cancelled');
CREATE INDEX delivery_runs_booking_idx ON delivery_runs (booking_id, created_at DESC);

COMMENT ON TABLE delivery_runs IS 'One trip out to a venue or one trip back: the window, the address as given to the driver, who is driving, and how far the trip has got (scheduled → assigned → dispatched → out_for_delivery → delivered, or failed)';
COMMENT ON COLUMN delivery_runs.vendor_id IS 'The booking''s vendor, copied so a vendor''s schedule does not join every booking they have';
COMMENT ON COLUMN delivery_runs.address IS 'Copied from the event when the run is planned; editing the event afterwards must not move the lorry';
COMMENT ON COLUMN delivery_runs.staff_ids IS 'Helpers riding along, as resources(kind = ''staff''); the driver is driver_id';
COMMENT ON COLUMN delivery_runs.attempt IS 'Which try this is. A failed run is never edited back to life — a retry is a new row with attempt + 1';
COMMENT ON COLUMN delivery_runs.contact_phone IS 'Who the driver rings at the gate. Shown to the assigned driver only, and only while the run is live';

-- ---------- 3. the step record learns two more phases ----------
-- `booking_inspections` already holds what was recorded at a step, with the customer's
-- acknowledgement and whether a code confirmed it. Pickup is a step like any other.
ALTER TABLE booking_inspections DROP CONSTRAINT booking_inspections_phase_check;
ALTER TABLE booking_inspections ADD CONSTRAINT booking_inspections_phase_check
  CHECK (phase IN ('handover', 'return', 'dispatch', 'delivery', 'pickup'));

-- migrate:down
ALTER TABLE booking_inspections DROP CONSTRAINT booking_inspections_phase_check;
DELETE FROM booking_inspections WHERE phase = 'pickup';
ALTER TABLE booking_inspections ADD CONSTRAINT booking_inspections_phase_check
  CHECK (phase IN ('handover', 'return', 'dispatch', 'delivery'));
DROP TABLE IF EXISTS delivery_runs;
DROP INDEX IF EXISTS resources_user_idx;
DROP INDEX IF EXISTS resources_vendor_user;
ALTER TABLE resources DROP COLUMN IF EXISTS user_id;
