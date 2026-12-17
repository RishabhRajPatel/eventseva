-- migrate:up
-- Phase H — admin intelligence: fraud detection, revenue, cities, categories, broadcasts, audit.
--
-- The audit first, so nothing here is built twice. Most of Phase H's brief is already standing:
--
--   * `admin_audit_log` records actor, action, target, timestamp and before/after for 26 call
--     sites. What it does NOT have is the request correlation id and any protection from being
--     rewritten — both added below.
--   * `cities` already has `is_active`, create/edit routes, an audit row per change, and a guard
--     that refuses to close the last open city. Cities are already never deleted.
--   * `categories` already has create/edit, `is_active`, a sort order, and `template` — which *is*
--     the "category-specific fields" the brief asks for, checked server-side by `checkTemplate`.
--   * `system_alerts` is an operational alert queue with resolve-and-attribute, used today for the
--     SMS budget. Fraud alerts are a different shape (a subject, a score, an investigation) and so
--     get their own tables rather than being forced into this one.
--   * `notifications` + `device_tokens` + the `pg_notify` push dispatcher deliver one notification
--     to one person in their own language. A broadcast is a *fan-out over that*, not a new channel.
--   * Every number Module 2 and Module 7 need already exists in `bookings`, `payments`, `refunds`,
--     `payouts`, `reviews`, `delivery_runs`, `disputes` and `booking_state_history`. Phase H adds
--     no money column anywhere; it reads what is already recorded.
--
-- So this migration is six things: the risk tables, the broadcast tables, city coverage, category
-- parents and images, an opt-out, and the two fixes to the audit log.

-- ---------------------------------------------------------------- 1. risk signals
--
-- A *signal* is one rule firing over one window for one subject. It is an observation, not an
-- accusation — the brief is explicit that a score is not proof, so the vocabulary here stays
-- descriptive: a rule fired, this is what it counted, this is the window it counted over.
--
-- **What is deliberately not stored.** `evidence` holds counts, rates and internal ids only. No
-- phone numbers, no OTP codes, no card or payment-instrument details, no IP addresses, no message
-- contents. A reviewer who needs the phone number of the customer on a case opens the customer —
-- where support already has it and where reading it is itself a role-checked act. Copying it into
-- a risk row would put personal data somewhere with a different audience and no reason to hold it.
CREATE TABLE risk_signals (
  id             bigserial PRIMARY KEY,

  subject_kind   text NOT NULL CHECK (subject_kind IN ('user', 'vendor')),
  subject_id     uuid NOT NULL,

  -- Which rule fired. The catalogue lives in code (`risk.rules.ts`) so that the weights and the
  -- reasoning sit next to each other and are reviewed together.
  rule           text NOT NULL,
  -- The rule's own weight at the time it fired, so an old signal keeps the score it was given even
  -- after the catalogue is retuned — the same discipline Phase G applies to commission rates.
  score          integer NOT NULL CHECK (score > 0 AND score <= 100),
  severity       text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),

  -- Half-open [from, to): the window the rule counted over.
  window_from    timestamptz NOT NULL,
  window_to      timestamptz NOT NULL,
  CONSTRAINT risk_signals_window CHECK (window_to > window_from),

  -- Counts and ids only. See the note above.
  evidence       jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at     timestamptz NOT NULL DEFAULT now()
);

-- The detector is idempotent: running it twice over the same window must not double anybody's
-- score. One row per (subject, rule, window) and a re-run is a no-op.
CREATE UNIQUE INDEX risk_signals_once
  ON risk_signals (subject_kind, subject_id, rule, window_from);

CREATE INDEX risk_signals_subject ON risk_signals (subject_kind, subject_id, id DESC);
CREATE INDEX risk_signals_recent ON risk_signals (created_at DESC);

-- ---------------------------------------------------------------- 2. risk cases
--
-- The investigation. A case opens when a subject's live signals clear the review threshold, and it
-- is closed by a person — never by the detector.
--
-- **Nothing in this table bans anybody.** Closing a case as `action_taken` records *that* a person
-- decided to act; the acting itself still goes through the routes that already exist for it
-- (`POST /v1/admin/users/:id/block`, `POST /v1/admin/vendors/:id/suspend`), each with its own role
-- and its own step-up. One place where a customer gets blocked, with one set of rules about it.
CREATE TABLE risk_cases (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  subject_kind   text NOT NULL CHECK (subject_kind IN ('user', 'vendor')),
  subject_id     uuid NOT NULL,

  -- The score at the moment the case opened, and the band it put the subject in. Kept rather than
  -- recomputed so the reviewer sees what triggered the review, not what the numbers say today.
  score          integer NOT NULL CHECK (score >= 0),
  band           text NOT NULL CHECK (band IN ('low', 'medium', 'high')),

  status         text NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open', 'investigating', 'cleared', 'action_taken')),

  assigned_to    uuid REFERENCES admin_users(id) ON DELETE SET NULL,

  opened_at      timestamptz NOT NULL DEFAULT now(),
  closed_at      timestamptz,
  closed_by      uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  -- Required to close: the brief asks for resolution notes, and a case closed without a reason
  -- teaches the next reviewer nothing.
  resolution     text,
  CONSTRAINT risk_cases_closed_has_reason CHECK (
    (status IN ('cleared', 'action_taken')) = (closed_at IS NOT NULL)
    AND (closed_at IS NULL OR (resolution IS NOT NULL AND length(btrim(resolution)) >= 3))
  )
);

-- One live case per subject: a second detector pass must join the open investigation rather than
-- start a rival one. Partial unique index, so the database wins the race rather than a check that
-- would lose it.
CREATE UNIQUE INDEX risk_cases_one_live_per_subject
  ON risk_cases (subject_kind, subject_id) WHERE closed_at IS NULL;

CREATE INDEX risk_cases_queue ON risk_cases (status, score DESC, opened_at);
CREATE INDEX risk_cases_assigned ON risk_cases (assigned_to) WHERE closed_at IS NULL;

-- Which signals belong to which case: the evidence the reviewer was looking at. A signal may be
-- attached to at most one case, so two cases cannot claim the same evidence.
CREATE TABLE risk_case_signals (
  case_id        uuid NOT NULL REFERENCES risk_cases(id) ON DELETE CASCADE,
  signal_id      bigint NOT NULL REFERENCES risk_signals(id) ON DELETE CASCADE,
  PRIMARY KEY (case_id, signal_id)
);
CREATE UNIQUE INDEX risk_case_signals_one_case ON risk_case_signals (signal_id);

-- The history: assigned, noted, cleared, acted on. Append-only (trigger below), because a record
-- of who decided what is worthless if the person who decided can edit it afterwards.
CREATE TABLE risk_case_events (
  id             bigserial PRIMARY KEY,
  case_id        uuid NOT NULL REFERENCES risk_cases(id) ON DELETE CASCADE,
  admin_id       uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  event          text NOT NULL,
  note           text,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX risk_case_events_case ON risk_case_events (case_id, id);

-- ---------------------------------------------------------------- 3. broadcasts
--
-- An announcement to many people. It is drafted, previewed against the real audience, and only
-- then sent — and the sending is a fan-out into `notifications`, so every announcement arrives
-- through the inbox and the push dispatcher that already work.
CREATE TABLE broadcasts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Both languages, always. Everything else in this product is bilingual and a broadcast that
  -- arrives in English for a Hindi-speaking vendor is a broadcast that does not get read.
  title_en       text NOT NULL CHECK (length(btrim(title_en)) BETWEEN 3 AND 80),
  title_hi       text NOT NULL CHECK (length(btrim(title_hi)) BETWEEN 3 AND 80),
  body_en        text NOT NULL CHECK (length(btrim(body_en)) BETWEEN 3 AND 500),
  body_hi        text NOT NULL CHECK (length(btrim(body_hi)) BETWEEN 3 AND 500),

  audience       text NOT NULL CHECK (audience IN ('customers', 'vendors')),
  -- Empty array means "no restriction on this dimension", the same rule Phase G's coupon
  -- restrictions use: an empty list restricts nothing rather than everything.
  city_ids       integer[] NOT NULL DEFAULT '{}',
  category_ids   integer[] NOT NULL DEFAULT '{}',

  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'cancelled')),
  scheduled_at   timestamptz,

  -- Filled in by the send, never by the client.
  recipients     integer NOT NULL DEFAULT 0 CHECK (recipients >= 0),
  sent_at        timestamptz,

  created_by     uuid NOT NULL REFERENCES admin_users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT broadcasts_sent_has_time CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT broadcasts_scheduled_has_time CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
);

CREATE INDEX broadcasts_queue ON broadcasts (status, created_at DESC);
CREATE INDEX broadcasts_due ON broadcasts (scheduled_at) WHERE status = 'scheduled';

-- Who received it. This table is how "prevent duplicate sending" is *enforced* rather than
-- checked: the primary key refuses a second row for the same person on the same broadcast, so a
-- retry, a double-click or two admins pressing send at once all converge on one notification each.
CREATE TABLE broadcast_recipients (
  broadcast_id   uuid NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_id bigint REFERENCES notifications(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (broadcast_id, user_id)
);

-- ---------------------------------------------------------------- 4. consent
--
-- Announcements are marketing; a booking update is not. One opt-out, and it covers only the
-- former — a vendor who has switched announcements off still hears that a customer booked them,
-- because that is the service they signed up for and not a campaign.
ALTER TABLE users ADD COLUMN announcements_opt_out boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN users.announcements_opt_out IS
  'Switches off admin broadcasts. Transactional notifications (bookings, payments, handover) are unaffected.';

-- ---------------------------------------------------------------- 5. city coverage
--
-- Which categories a city is open for. No rows for a city means every active category — a new city
-- does not have to be configured before it works, and the rule matches the coupon restrictions and
-- the broadcast targeting above.
CREATE TABLE city_categories (
  city_id        integer NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
  category_id    integer NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (city_id, category_id)
);

-- ---------------------------------------------------------------- 6. categories
--
-- Subcategories, and a real image.
--
-- **Existing rows do not move.** `parent_id` is NULL for every category that exists, which is what
-- the apps show today and what they keep showing. A subcategory is an optional refinement a vendor
-- may pick instead of the parent; nothing is forced to use one.
--
-- Two rules keep the rest of the system valid:
--
--   1. **One level.** A category with a parent may not itself be a parent. Arbitrary depth would
--      mean every query that touches categories grows a recursive CTE, which is a large change to
--      twenty files in exchange for a shape nobody has asked for.
--   2. **A child cannot change how things are booked.** `booking_type` and `template` are what the
--      engine prices and validates against, so a child inherits them from its parent and the
--      update route refuses to set them on a child. Without this, moving a vendor into a
--      subcategory could silently change the rules their existing services were built under.
ALTER TABLE categories ADD COLUMN parent_id integer REFERENCES categories(id) ON DELETE RESTRICT;
ALTER TABLE categories ADD COLUMN image_url text CHECK (image_url IS NULL OR image_url ~ '^https://');

ALTER TABLE categories ADD CONSTRAINT categories_not_self CHECK (parent_id IS NULL OR parent_id <> id);

CREATE INDEX categories_parent ON categories (parent_id, sort_order) WHERE parent_id IS NOT NULL;

CREATE FUNCTION categories_one_level() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A child may not have a parent that is itself a child.
  IF NEW.parent_id IS NOT NULL
     AND (SELECT parent_id FROM categories WHERE id = NEW.parent_id) IS NOT NULL THEN
    RAISE EXCEPTION 'A subcategory cannot have subcategories of its own.'
      USING ERRCODE = 'check_violation';
  END IF;
  -- A category that already has children may not become a child.
  IF NEW.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM categories WHERE parent_id = NEW.id) THEN
    RAISE EXCEPTION 'This category has subcategories, so it cannot become one.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER categories_one_level_trigger
  BEFORE INSERT OR UPDATE OF parent_id ON categories
  FOR EACH ROW EXECUTE FUNCTION categories_one_level();

-- ---------------------------------------------------------------- 7. the audit log itself
--
-- Two gaps, both in the brief.
--
-- **The correlation id.** `booking_state_history` already records which HTTP request caused each
-- state change, by reading a transaction-local setting the connection helper puts in place. The
-- audit log can read the same setting, so one request that approves a vendor, writes an audit row
-- and moves a booking is one id across all three. The DEFAULT covers writes inside a transaction;
-- the shared helper in `admin/audit.ts` passes the id explicitly so that writes outside one are
-- covered too.
ALTER TABLE admin_audit_log
  ADD COLUMN request_id text DEFAULT NULLIF(current_setting('eventseva.request_id', true), '');

CREATE INDEX admin_audit_log_request ON admin_audit_log (request_id) WHERE request_id IS NOT NULL;

-- Reading the log by target is how an investigation actually proceeds ("everything that ever
-- happened to this vendor"), and that was a sequential scan until now.
CREATE INDEX admin_audit_log_target ON admin_audit_log (target_type, target_id, id DESC);
CREATE INDEX admin_audit_log_actor ON admin_audit_log (admin_id, id DESC);

-- **Append-only.** The brief asks for the log to be protected from ordinary admin modification.
-- The application never updates or deletes an audit row, so a trigger costs nothing and closes the
-- case where somebody with a database session tidies up after themselves. A migration that genuinely
-- needs to rewrite history can drop the trigger, do it, and put it back — deliberately, in a
-- reviewed file, rather than in a session nobody sees.
CREATE FUNCTION admin_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only (attempted %).', TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER admin_audit_log_append_only
  BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only();

-- The same protection for the new case history.
CREATE TRIGGER risk_case_events_append_only
  BEFORE UPDATE OR DELETE ON risk_case_events
  FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only();

-- And for the record of who was sent what: a delivery record that can be edited afterwards cannot
-- answer "did this person receive the announcement?", which is the only question it exists for.
CREATE TRIGGER broadcast_recipients_append_only
  BEFORE UPDATE OR DELETE ON broadcast_recipients
  FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only();

-- ---------------------------------------------------------------- 8. read-side indexes
--
-- Module 9 asks for aggregation instead of repeated full-table queries. The dashboards below group
-- bookings by day, by city and by category over a date range, and payments by the day the money
-- actually arrived; these are the four access paths that were not already indexed.
CREATE INDEX bookings_day_status ON bookings (day, status);
-- On the column itself, not on `paid_at AT TIME ZONE …`. The reports compare against an instant
-- range (`>= $1::timestamp AT TIME ZONE 'Asia/Kolkata'`) precisely so that the column stays bare
-- and an index on it stays reachable; an index on the converted expression would only be used by
-- the non-sargable form these queries exist to avoid.
CREATE INDEX payments_paid_day ON payments (paid_at) WHERE status IN ('paid', 'refunded');
CREATE INDEX reviews_vendor_visible ON reviews (vendor_id, rating) WHERE NOT is_hidden;
CREATE INDEX delivery_runs_ontime ON delivery_runs (vendor_id, completed_at) WHERE status = 'delivered';

-- migrate:down
DROP INDEX IF EXISTS delivery_runs_ontime;
DROP INDEX IF EXISTS reviews_vendor_visible;
DROP INDEX IF EXISTS payments_paid_day;
DROP INDEX IF EXISTS bookings_day_status;

DROP TRIGGER IF EXISTS broadcast_recipients_append_only ON broadcast_recipients;
DROP TRIGGER IF EXISTS risk_case_events_append_only ON risk_case_events;
DROP TRIGGER IF EXISTS admin_audit_log_append_only ON admin_audit_log;
DROP FUNCTION IF EXISTS admin_audit_append_only();

DROP INDEX IF EXISTS admin_audit_log_actor;
DROP INDEX IF EXISTS admin_audit_log_target;
DROP INDEX IF EXISTS admin_audit_log_request;
ALTER TABLE admin_audit_log DROP COLUMN IF EXISTS request_id;

DROP TRIGGER IF EXISTS categories_one_level_trigger ON categories;
DROP FUNCTION IF EXISTS categories_one_level();
DROP INDEX IF EXISTS categories_parent;
ALTER TABLE categories DROP CONSTRAINT IF EXISTS categories_not_self;
ALTER TABLE categories DROP COLUMN IF EXISTS image_url;
ALTER TABLE categories DROP COLUMN IF EXISTS parent_id;

DROP TABLE IF EXISTS city_categories;

ALTER TABLE users DROP COLUMN IF EXISTS announcements_opt_out;

DROP TABLE IF EXISTS broadcast_recipients;
DROP TABLE IF EXISTS broadcasts;

DROP TABLE IF EXISTS risk_case_events;
DROP TABLE IF EXISTS risk_case_signals;
DROP TABLE IF EXISTS risk_cases;
DROP TABLE IF EXISTS risk_signals;
