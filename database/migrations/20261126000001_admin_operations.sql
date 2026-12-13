-- migrate:up
-- Phase G — admin business operations: KYC, commission, disputes, refunds, coupons.
--
-- The audit first, so nothing here is built twice. What already exists and is therefore *not*
-- rebuilt:
--
--   * `admin_users` + `AdminGuard` + `@AdminRoles` — four roles (super, support, verifier,
--     finance), a per-request role check, TOTP at login and a step-up re-check for sensitive
--     actions. Phase G adds routes to it and changes none of it.
--   * `admin_audit_log` — who did what, with before/after. Every new action writes here.
--   * `vendor_documents`, `vendors.status` and the approve / reject / hold routes, with private,
--     expiring document links that only `verifier` and `super` ever receive.
--   * `coupons` + `coupon_redemptions` — the whole redemption path, including the `FOR UPDATE` on
--     the coupon row that makes `max_uses` hold under concurrency, and a server-side discount that
--     is never taken from the client.
--   * `refunds` — the provider-independent outbound queue, with retries and reconciliation.
--   * `booking_charges`, `damage_reports` — money and evidence already argued over by two parties.
--   * `platform_settings.commission_percent` — one platform-wide rate.
--
-- What is genuinely missing is in four places, and this migration is those four.

-- ---------------------------------------------------------------- 1. commission
--
-- Today there is exactly one commission number for the whole platform, and changing it changes
-- what *every* future booking pays. The brief asks for three scopes, two kinds, an effective date
-- and a history — and, most importantly, for a rate change never to move a booking that has
-- already happened.
--
-- The second half of that is already true and stays true: `bookings.commission_paise` is written
-- when the booking is made and nothing re-reads a rate afterwards. What this adds is the record of
-- *which rule* produced that number, so the question "why was this booking charged 12%?" has an
-- answer years later, when the rule itself is long superseded.
CREATE TABLE commission_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Most specific wins at read time: vendor, then category, then platform.
  scope          text NOT NULL CHECK (scope IN ('platform', 'category', 'vendor')),
  category_id    integer REFERENCES categories(id) ON DELETE CASCADE,
  vendor_id      uuid REFERENCES vendors(id) ON DELETE CASCADE,

  kind           text NOT NULL CHECK (kind IN ('percent', 'fixed')),
  -- Two decimal places, because 2.5% is a real commercial term and an integer cannot hold it.
  percent        numeric(5, 2) CHECK (percent >= 0 AND percent <= 100),
  fixed_paise    integer CHECK (fixed_paise >= 0 AND fixed_paise <= 100000000),

  effective_from timestamptz NOT NULL,
  -- Null means "until further notice". Closing a rule is how a new one starts.
  effective_to   timestamptz,
  note           text CHECK (note IS NULL OR length(note) <= 300),

  created_by     uuid NOT NULL REFERENCES admin_users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),

  -- The scope and the thing it points at are one fact, so neither can be half-set.
  CONSTRAINT commission_rules_scope_target CHECK (
    (scope = 'platform' AND category_id IS NULL AND vendor_id IS NULL)
    OR (scope = 'category' AND category_id IS NOT NULL AND vendor_id IS NULL)
    OR (scope = 'vendor'   AND vendor_id IS NOT NULL AND category_id IS NULL)
  ),
  -- So is the kind and the number it is expressed in. "Percent with a fixed amount" is not a rate.
  CONSTRAINT commission_rules_kind_value CHECK (
    (kind = 'percent' AND percent IS NOT NULL AND fixed_paise IS NULL)
    OR (kind = 'fixed' AND fixed_paise IS NOT NULL AND percent IS NULL)
  ),
  CONSTRAINT commission_rules_period CHECK (effective_to IS NULL OR effective_to > effective_from)
);

/**
 * The thing a rule applies to, as one value, so the database can hold the rule that matters most:
 * **two rules for the same target may not overlap in time.**
 *
 * Without this, "which rate applied on 3 March" has more than one answer, and the one a booking got
 * would depend on which row the planner happened to return first. With it, resolution is a lookup
 * rather than a judgement, and an admin who tries to create an overlapping rule is told so instead
 * of quietly producing an ambiguity nobody sees until the invoices disagree.
 */
ALTER TABLE commission_rules ADD COLUMN scope_key text GENERATED ALWAYS AS (
  CASE scope WHEN 'platform' THEN 'platform'
             WHEN 'category' THEN 'category:' || category_id
             ELSE 'vendor:' || vendor_id END
) STORED;

ALTER TABLE commission_rules ADD CONSTRAINT commission_rules_no_overlap
  EXCLUDE USING gist (scope_key WITH =, tstzrange(effective_from, effective_to) WITH &&);

COMMENT ON TABLE commission_rules IS 'What EventSeva charges, by platform, category or vendor, over a period. Most specific wins; two rules for one target can never overlap in time';
COMMENT ON COLUMN commission_rules.effective_to IS 'Null means until further notice. A rule is never edited in place — it is closed and a new one starts';

-- Resolution reads "the rule for this target covering this instant", which is this index exactly.
CREATE INDEX commission_rules_lookup_idx ON commission_rules (scope_key, effective_from DESC);

/**
 * The rule a booking was actually charged under.
 *
 * `bookings.commission_paise` is, and remains, the money. This column is the *why*: it is written
 * once when the booking is made and never again, so a rate changed next year cannot make last
 * year's booking unexplainable. Nullable, because every booking taken before this phase was priced
 * from `platform_settings` and honestly has no rule to point at — and inventing one for them would
 * be a worse record than none.
 */
ALTER TABLE bookings ADD COLUMN commission_rule_id uuid REFERENCES commission_rules(id);
COMMENT ON COLUMN bookings.commission_rule_id IS 'The commission_rules row this booking''s commission_paise was computed from. Written once, at creation; null for bookings made before Phase G';

-- ---------------------------------------------------------------- 2. disputes
--
-- There are already two places where two parties disagree about money: a `booking_charges` row the
-- customer marked `disputed`, and a Phase E `damage_reports` row somebody escalated. Both are
-- listed on the admin panel's disputes page, and neither has a case file: no status beyond the
-- argument itself, no internal notes, no record of who decided what and why.
--
-- This is that case file. It does not replace either of them — a dispute *points at* the charge or
-- the report it is about, so the money stays where the money already is.
CREATE TABLE disputes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES bookings(id),

  kind           text NOT NULL CHECK (kind IN ('charge', 'damage', 'service', 'payment', 'other')),
  -- What it is about, when it is about something that already exists.
  charge_id      uuid REFERENCES booking_charges(id) ON DELETE SET NULL,
  damage_report_id uuid REFERENCES damage_reports(id) ON DELETE SET NULL,

  raised_by_role text NOT NULL CHECK (raised_by_role IN ('customer', 'vendor', 'admin')),
  -- No foreign key: an admin is a row in `admin_users`, not in `users`, so a key to either one
  -- would refuse half the rows. `raised_by_role` says which table it points at — the arrangement
  -- `admin_audit_log` and Phase E's history already use.
  raised_by      uuid,

  subject        text NOT NULL CHECK (length(btrim(subject)) BETWEEN 3 AND 200),
  details        text NOT NULL CHECK (length(btrim(details)) BETWEEN 3 AND 4000),
  -- The money being argued about, when there is a number. Null for "they never turned up".
  amount_paise   integer CHECK (amount_paise IS NULL OR (amount_paise > 0 AND amount_paise <= 100000000)),

  status         text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'under_review', 'resolved', 'rejected', 'escalated')),
  assigned_to    uuid REFERENCES admin_users(id),

  -- The outcome. `decision` is which way it went; `decision_note` is why, in words.
  decision       text CHECK (decision IN ('customer', 'vendor', 'split', 'no_fault')),
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 4000),
  resolved_by    uuid REFERENCES admin_users(id),
  resolved_at    timestamptz,

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  -- Finished and the moment it finished are one fact; so are finished and somebody finishing it.
  CONSTRAINT disputes_resolved_check CHECK ((status IN ('resolved', 'rejected')) = (resolved_at IS NOT NULL)),
  CONSTRAINT disputes_resolver_check CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)),
  -- A resolved dispute says which way it went. A rejected one is "there was nothing in this".
  -- Named for what it checks and not after the column, because `decision`'s own CHECK above already
  -- takes the name Postgres would generate.
  CONSTRAINT disputes_resolved_has_decision CHECK (status <> 'resolved' OR decision IS NOT NULL)
);

COMMENT ON TABLE disputes IS 'A case file for an argument about one booking: what it is about, who raised it, who is looking at it, and how it ended. Points at the charge or damage report it concerns rather than copying the money';

-- The queue, which is "what is still open", oldest first because the oldest has waited longest.
CREATE INDEX disputes_open_idx ON disputes (created_at) WHERE status IN ('open', 'under_review', 'escalated');
CREATE INDEX disputes_booking_idx ON disputes (booking_id, created_at DESC);
CREATE INDEX disputes_assigned_idx ON disputes (assigned_to, created_at DESC) WHERE assigned_to IS NOT NULL;
-- One live dispute per charge and per damage report: two case files for one argument is two answers.
CREATE UNIQUE INDEX disputes_one_live_per_charge ON disputes (charge_id)
  WHERE charge_id IS NOT NULL AND status NOT IN ('resolved', 'rejected');
CREATE UNIQUE INDEX disputes_one_live_per_report ON disputes (damage_report_id)
  WHERE damage_report_id IS NOT NULL AND status NOT IN ('resolved', 'rejected');

/**
 * Everything that has happened to a dispute, in order and **append-only**.
 *
 * "Maintain immutable decision history" is not something a service can promise: a service is one
 * UPDATE away from breaking it, and the first time anyone did, the row would simply change and
 * nothing would say it had. So the database refuses — a trigger that raises rather than a rule that
 * silently does nothing, because a caller trying to rewrite a decision should get an error it
 * cannot miss.
 */
CREATE TABLE dispute_events (
  id          bigserial PRIMARY KEY,
  dispute_id  uuid NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (event IN (
                'opened', 'assigned', 'status_changed', 'note', 'evidence_requested',
                'evidence_added', 'decided', 'escalated', 'reopened')),
  actor_id    uuid,
  actor_role  text NOT NULL CHECK (actor_role IN ('customer', 'vendor', 'admin', 'system')),
  -- Admin-only working notes. The apps never read this table.
  internal    boolean NOT NULL DEFAULT false,
  note        text CHECK (note IS NULL OR length(note) <= 4000),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX dispute_events_idx ON dispute_events (dispute_id, id);

/** Evidence either side attached. Also append-only: evidence is added, never replaced. */
CREATE TABLE dispute_evidence (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id  uuid NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('customer', 'vendor', 'admin')),
  photo_id    text CHECK (photo_id IS NULL OR length(photo_id) <= 255),
  note        text CHECK (note IS NULL OR length(note) <= 4000),
  uploaded_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- A piece of evidence is a picture, or a statement, or both — but not neither.
  CONSTRAINT dispute_evidence_content CHECK (photo_id IS NOT NULL OR note IS NOT NULL)
);

CREATE INDEX dispute_evidence_idx ON dispute_evidence (dispute_id, created_at);

CREATE OR REPLACE FUNCTION admin_ops_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER dispute_events_append_only
  BEFORE UPDATE OR DELETE ON dispute_events
  FOR EACH ROW EXECUTE FUNCTION admin_ops_append_only();

CREATE TRIGGER dispute_evidence_append_only
  BEFORE UPDATE OR DELETE ON dispute_evidence
  FOR EACH ROW EXECUTE FUNCTION admin_ops_append_only();

COMMENT ON TABLE dispute_events IS 'Everything that has happened to a dispute, in order. Append-only, enforced by a trigger; `internal` rows are admin working notes and are never shown to either party';
COMMENT ON TABLE dispute_evidence IS 'Photos and statements attached to a dispute. Append-only: evidence is added, never replaced or removed';

-- ---------------------------------------------------------------- 3. refund requests
--
-- Refunding already works and is not touched: `POST /v1/admin/bookings/:id/refund` is finance-only,
-- requires a fresh 2FA code, caps the amount at what was actually captured less what has already
-- gone back, optionally takes it off the vendor's payout, writes the audit row, and hands the money
-- to the `refunds` queue rather than to a gateway.
--
-- What has no home is everything *before* that: somebody asking. A request has a reason, an
-- amount, a decision and a decider, and until now the only record of one was a support
-- conversation.
CREATE TABLE refund_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id     uuid NOT NULL REFERENCES bookings(id),
  -- Set when the request came out of an argument, so the two files point at each other.
  dispute_id     uuid REFERENCES disputes(id) ON DELETE SET NULL,

  requested_by_role text NOT NULL CHECK (requested_by_role IN ('customer', 'vendor', 'admin')),
  requested_by   uuid,
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  amount_paise   integer NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 100000000),
  /**
   * Whether the money should come off the vendor's payout instead of EventSeva's margin. Recorded
   * on the request so the decision is reviewed rather than chosen at the moment of execution.
   */
  from_vendor_payout boolean NOT NULL DEFAULT false,

  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'processed', 'failed')),
  decided_by     uuid REFERENCES admin_users(id),
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 500),

  -- The queued refund this request produced, once it has been executed.
  refund_id      uuid REFERENCES refunds(id) ON DELETE SET NULL,
  processed_at   timestamptz,
  last_error     text,

  /**
   * The caller's own key for "this request", so a retried POST — a tapped button, a lost reply, a
   * client that retries on timeout — produces one request and not two. Unique across the table,
   * which is what makes the guarantee a guarantee rather than a check that can lose a race.
   */
  idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 120),

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT refund_requests_decided_check CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT refund_requests_decider_check CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CONSTRAINT refund_requests_processed_check CHECK ((status = 'processed') = (processed_at IS NOT NULL)),
  -- A processed request points at the refund it produced. Money without a record is the thing to
  -- make impossible.
  CONSTRAINT refund_requests_refund_check CHECK (status <> 'processed' OR refund_id IS NOT NULL)
);

CREATE UNIQUE INDEX refund_requests_idempotency ON refund_requests (idempotency_key) WHERE idempotency_key IS NOT NULL;
-- The finance queue: what is waiting on somebody, oldest first.
CREATE INDEX refund_requests_pending_idx ON refund_requests (created_at) WHERE status IN ('pending', 'approved');
CREATE INDEX refund_requests_booking_idx ON refund_requests (booking_id, created_at DESC);
/**
 * One live request per booking. Two people asking for the same money twice is exactly the duplicate
 * this module exists to prevent, and a partial index is a cheaper and more reliable guard than any
 * amount of checking in a service.
 */
CREATE UNIQUE INDEX refund_requests_one_live_per_booking ON refund_requests (booking_id)
  WHERE status IN ('pending', 'approved');

COMMENT ON TABLE refund_requests IS 'A request for money back on a booking: who asked, why, how much, who decided, and the queued refund it produced. One live request per booking';

-- ---------------------------------------------------------------- 4. coupons
--
-- `coupons` already carries a category, a minimum, a cap, a usage limit, a per-customer limit and
-- dates, and `CouponsService` already locks the coupon row so two customers racing for the last
-- use cannot both win. Two of the brief's restrictions had nowhere to live.
--
-- Join tables rather than arrays on `coupons`: a city or a vendor that is deleted must not leave a
-- coupon pointing at something that is not there, and only a foreign key makes that true.
CREATE TABLE coupon_cities (
  coupon_id integer NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  city_id   integer NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
  PRIMARY KEY (coupon_id, city_id)
);

CREATE TABLE coupon_vendors (
  coupon_id integer NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  vendor_id uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  PRIMARY KEY (coupon_id, vendor_id)
);

COMMENT ON TABLE coupon_cities IS 'Cities a coupon is limited to. No rows at all means every city — an empty restriction list restricts nothing';
COMMENT ON TABLE coupon_vendors IS 'Vendors a coupon is limited to. No rows at all means every vendor';

-- ---------------------------------------------------------------- 5. KYC
--
-- `vendors.status` already carries draft → pending → approved / rejected / on_hold, and the admin
-- routes already approve, reject and hold with an audit row and a notification each. The one thing
-- the brief asks for that has no state is **"request additional information"**: a verifier saying
-- "send me the GST certificate" is not a rejection and not a suspension, and today it can only be
-- done by rejecting, which reads to the vendor as a no.
--
-- No new status: the vendor goes back to `draft`, which is the state they can edit and resubmit
-- from, and this column records that it was asked for rather than refused — so the Partner app can
-- say "we need one more thing" instead of "you were turned down".
ALTER TABLE vendors ADD COLUMN info_requested_at timestamptz;
ALTER TABLE vendors ADD COLUMN info_requested text CHECK (info_requested IS NULL OR length(info_requested) <= 500);

COMMENT ON COLUMN vendors.info_requested IS 'What a verifier asked the vendor to send or fix, when the profile was returned for more information rather than rejected';

-- migrate:down
ALTER TABLE vendors DROP COLUMN IF EXISTS info_requested;
ALTER TABLE vendors DROP COLUMN IF EXISTS info_requested_at;
DROP TABLE IF EXISTS coupon_vendors;
DROP TABLE IF EXISTS coupon_cities;
DROP TABLE IF EXISTS refund_requests;
DROP TRIGGER IF EXISTS dispute_evidence_append_only ON dispute_evidence;
DROP TRIGGER IF EXISTS dispute_events_append_only ON dispute_events;
DROP FUNCTION IF EXISTS admin_ops_append_only();
DROP TABLE IF EXISTS dispute_evidence;
DROP TABLE IF EXISTS dispute_events;
DROP TABLE IF EXISTS disputes;
ALTER TABLE bookings DROP COLUMN IF EXISTS commission_rule_id;
DROP TABLE IF EXISTS commission_rules;
