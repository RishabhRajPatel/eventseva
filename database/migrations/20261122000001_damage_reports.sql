-- migrate:up
-- Phase E — damage, missing items and repair.
--
-- What already existed, and is therefore not rebuilt here:
--   * `inventory_movements` — the ledger, with the bucket a move touched and that bucket either side
--     of it (Phase C). Damage, repair, maintenance and write-off are already movements.
--   * `booking_lines.damaged_qty / missing_qty / returned_qty` — the counts taken at the return.
--   * `booking_inspections` — the step record, with photos and the customer's coded acknowledgement.
--   * `booking_charges` — money proposed by a vendor and accepted, disputed, waived or resolved by
--     an admin. It is already an auditable record that debits nobody; STEP 8 asks for exactly that,
--     so damage charges keep using it rather than growing a second one beside it.
--   * `inventory_items.condition`, and the stock actions that move units between buckets.
--
-- What was missing is the thing between "3 chairs came back broken" and "the yard has 3 fewer good
-- chairs": **why**, **whose fault**, **what it costs to put right**, and the argument about it.

-- ---------- 1. what an item was like when it left ----------
--
-- The return already records what came back. Nothing recorded what went out, so every argument
-- about a scratch started with one side's memory against the other's. A chair that left with a
-- cracked leg and came back with a cracked leg is not damage, and until now there was no way to say so.
ALTER TABLE booking_lines
  ADD COLUMN dispatch_condition text CHECK (dispatch_condition IN ('new', 'good', 'used', 'needs_repair')),
  ADD COLUMN dispatch_note     text CHECK (dispatch_note IS NULL OR length(dispatch_note) <= 500);

COMMENT ON COLUMN booking_lines.dispatch_condition IS 'The condition these units were in when they left the yard; the "before" a damage report is argued against';
COMMENT ON COLUMN booking_lines.dispatch_note IS 'Defects the item already had at dispatch, written down so they are not charged for later';

-- ---------- 2. the report ----------
--
-- One row per incident on one booking line. `kind` carries both of the things the brief asks for:
-- a damage report and a missing-item investigation differ in three columns, not in their lifecycle,
-- their evidence, their history or who may see them — two tables would have been the same table
-- twice.
CREATE TABLE damage_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id      uuid NOT NULL REFERENCES bookings(id),
  -- Denormalised from the booking so a vendor's open reports are one indexed read.
  vendor_id       uuid NOT NULL REFERENCES vendors(id),
  booking_line_id uuid NOT NULL REFERENCES booking_lines(id),
  -- Nullable: an item written off and deleted must not take its own history with it.
  inventory_item_id uuid REFERENCES inventory_items(id),

  kind            text NOT NULL CHECK (kind IN ('damage', 'missing')),
  qty             integer NOT NULL CHECK (qty >= 1 AND qty <= 100000),
  category        text NOT NULL CHECK (category IN (
                    'broken', 'torn', 'stained', 'burnt', 'scratched', 'part_missing',
                    'water_damage', 'soiled', 'lost', 'not_returned', 'other')),
  description     text NOT NULL CHECK (length(btrim(description)) BETWEEN 3 AND 2000),

  -- The before and after, as conditions rather than prose.
  condition_before text CHECK (condition_before IN ('new', 'good', 'used', 'needs_repair')),
  condition_after  text CHECK (condition_after IN ('new', 'good', 'used', 'needs_repair')),

  -- What it was thought to cost, and what it turned out to cost. Both in paise, like all money here.
  estimated_cost_paise integer NOT NULL DEFAULT 0 CHECK (estimated_cost_paise >= 0 AND estimated_cost_paise <= 100000000),
  actual_cost_paise    integer CHECK (actual_cost_paise IS NULL OR (actual_cost_paise >= 0 AND actual_cost_paise <= 100000000)),

  -- ---------- missing items only ----------
  expected_qty    integer CHECK (expected_qty IS NULL OR expected_qty >= 0),
  returned_qty    integer CHECK (returned_qty IS NULL OR returned_qty >= 0),
  /**
   * STEP 5 is explicit: do not automatically assign liability to the customer. So this starts at
   * `undetermined` and only a person moves it. `no_fault` exists because sometimes nobody is to
   * blame — a tent pole that failed from age is the vendor's own wear, not anyone's carelessness.
   */
  responsible_party text NOT NULL DEFAULT 'undetermined'
                      CHECK (responsible_party IN ('undetermined', 'customer', 'vendor', 'driver', 'shared', 'no_fault')),
  resolution      text CHECK (resolution IS NULL OR length(resolution) <= 2000),

  -- ---------- repair ----------
  repair_status   text NOT NULL DEFAULT 'not_required'
                    CHECK (repair_status IN ('not_required', 'requested', 'in_progress', 'repaired', 'written_off')),
  repaired_at     timestamptz,

  -- ---------- lifecycle ----------
  status          text NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'under_review', 'agreed', 'disputed', 'escalated', 'resolved', 'withdrawn')),
  -- The money, when there is any. A report may exist with no charge at all: that is what happens
  -- when a vendor decides to absorb it, and it is still worth recording against the item.
  charge_id       uuid REFERENCES booking_charges(id) ON DELETE SET NULL,

  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,

  -- A missing-item report carries the two counts it is the difference between; a damage report does not.
  CONSTRAINT damage_reports_missing_check CHECK ((kind = 'missing') = (expected_qty IS NOT NULL AND returned_qty IS NOT NULL)),
  -- "Repaired" and the moment it was repaired are one fact.
  CONSTRAINT damage_reports_repaired_check CHECK ((repair_status = 'repaired') = (repaired_at IS NOT NULL)),
  CONSTRAINT damage_reports_resolved_check CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
  -- Nothing is repaired that was never broken.
  CONSTRAINT damage_reports_repair_kind_check CHECK (repair_status = 'not_required' OR kind = 'damage')
);

COMMENT ON TABLE damage_reports IS 'One damage incident or one missing-item investigation on one booking line: what happened, what it costs, whose fault (if anyone''s), and how the argument about it ended';
COMMENT ON COLUMN damage_reports.responsible_party IS 'Starts undetermined and is only ever moved by a person. Liability is never assigned to the customer automatically';
COMMENT ON COLUMN damage_reports.charge_id IS 'The booking_charges row this report produced, if any. A report with no charge is a vendor absorbing the cost, and is still on the item''s record';

CREATE INDEX damage_reports_booking_idx ON damage_reports (booking_id, created_at DESC);
-- A vendor's queue is "what is still open", so the index carries only those rows.
CREATE INDEX damage_reports_open_idx ON damage_reports (vendor_id, created_at DESC) WHERE status NOT IN ('resolved', 'withdrawn');
CREATE INDEX damage_reports_item_idx ON damage_reports (inventory_item_id, created_at DESC) WHERE inventory_item_id IS NOT NULL;
CREATE INDEX damage_reports_line_idx ON damage_reports (booking_line_id);
-- The admin queue: everything escalated, oldest first, because the oldest has waited longest.
CREATE INDEX damage_reports_escalated_idx ON damage_reports (created_at) WHERE status = 'escalated';
-- Repairs still to finish.
CREATE INDEX damage_reports_repair_idx ON damage_reports (vendor_id, repair_status) WHERE repair_status IN ('requested', 'in_progress');

-- ---------- 3. evidence, which is added and never replaced ----------
CREATE TABLE damage_evidence (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id   uuid NOT NULL REFERENCES damage_reports(id) ON DELETE CASCADE,
  -- 'before' is what the item was like leaving the yard, 'after' what came back, 'support' anything
  -- either side adds later — a repair bill, a photo taken at the venue.
  role        text NOT NULL CHECK (role IN ('before', 'after', 'support')),
  photo_id    text CHECK (photo_id IS NULL OR length(photo_id) <= 255),
  note        text CHECK (note IS NULL OR length(note) <= 2000),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_role text NOT NULL CHECK (uploaded_role IN ('vendor', 'customer', 'admin')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- A piece of evidence is a picture, or a written statement, or both — but not neither.
  CONSTRAINT damage_evidence_content_check CHECK (photo_id IS NOT NULL OR note IS NOT NULL)
);

CREATE INDEX damage_evidence_report_idx ON damage_evidence (report_id, created_at);

-- ---------- 4. the history ----------
CREATE TABLE damage_report_events (
  id         bigserial PRIMARY KEY,
  report_id  uuid NOT NULL REFERENCES damage_reports(id) ON DELETE CASCADE,
  event      text NOT NULL CHECK (event IN (
               'opened', 'comment', 'evidence_added', 'status_changed', 'cost_changed',
               'repair_changed', 'responsibility_set', 'escalated', 'resolved', 'withdrawn')),
  /**
   * Deliberately no foreign key: an admin is a row in `admin_users`, not in `users`, so a key to
   * either one would refuse half the history. `actor_role` says which table it points at — the same
   * arrangement `admin_audit_log` already uses.
   */
  actor_id   uuid,
  actor_role text NOT NULL CHECK (actor_role IN ('vendor', 'customer', 'admin', 'system')),
  note       text CHECK (note IS NULL OR length(note) <= 2000),
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX damage_report_events_idx ON damage_report_events (report_id, id);

-- ---------- 5. the part that makes "complete history" true ----------
--
-- "Prevent evidence replacement without history" and "preserve immutable audit history" are not
-- things a service can promise on its own: a service is one `UPDATE` away from breaking them, and
-- the first time anyone did it the row would simply change and nothing would say it had.
--
-- So the database refuses. A trigger that raises is deliberately chosen over a rule that silently
-- does nothing: a caller that tries to rewrite evidence gets an error it cannot miss, rather than a
-- success and no change.
CREATE OR REPLACE FUNCTION damage_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER damage_evidence_append_only
  BEFORE UPDATE OR DELETE ON damage_evidence
  FOR EACH ROW EXECUTE FUNCTION damage_append_only();

CREATE TRIGGER damage_report_events_append_only
  BEFORE UPDATE OR DELETE ON damage_report_events
  FOR EACH ROW EXECUTE FUNCTION damage_append_only();

COMMENT ON TABLE damage_evidence IS 'Photos and statements attached to a damage report. Append-only, enforced by a trigger: evidence is added, never replaced or removed';
COMMENT ON TABLE damage_report_events IS 'Everything that has happened to a damage report, in order. Append-only, enforced by a trigger';

-- migrate:down
DROP TRIGGER IF EXISTS damage_report_events_append_only ON damage_report_events;
DROP TRIGGER IF EXISTS damage_evidence_append_only ON damage_evidence;
DROP FUNCTION IF EXISTS damage_append_only();
DROP TABLE IF EXISTS damage_report_events;
DROP TABLE IF EXISTS damage_evidence;
DROP TABLE IF EXISTS damage_reports;
ALTER TABLE booking_lines DROP COLUMN IF EXISTS dispatch_note;
ALTER TABLE booking_lines DROP COLUMN IF EXISTS dispatch_condition;
