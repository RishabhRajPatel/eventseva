-- GENERATED FILE: do not edit. Run `pnpm --filter @eventseva/backend db:docs` after adding a migration.
-- The whole EventSeva schema after every migration in database/migrations.

--
-- PostgreSQL database dump
--

--
-- Name: btree_gist; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

--
-- Name: EXTENSION btree_gist; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';

--
-- Name: admin_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.admin_role AS ENUM (
    'super',
    'support',
    'verifier',
    'finance'
);

--
-- Name: booking_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.booking_state AS ENUM (
    'draft',
    'pending_vendor',
    'awaiting_payment',
    'confirmed',
    'in_progress',
    'return_pending',
    'completed',
    'cancelled',
    'expired',
    'disputed'
);

--
-- Name: booking_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.booking_status AS ENUM (
    'requested',
    'accepted',
    'rejected',
    'expired',
    'confirmed',
    'completed',
    'cancelled_by_customer',
    'cancelled_by_vendor'
);

--
-- Name: media_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.media_type AS ENUM (
    'photo',
    'video'
);

--
-- Name: payment_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payment_status AS ENUM (
    'created',
    'paid',
    'failed',
    'refunded'
);

--
-- Name: payment_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payment_type AS ENUM (
    'advance',
    'final',
    'refund',
    'deposit'
);

--
-- Name: payout_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payout_status AS ENUM (
    'scheduled',
    'processing',
    'paid',
    'failed',
    'held'
);

--
-- Name: pricing_unit; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.pricing_unit AS ENUM (
    'per_event',
    'per_day',
    'per_shift',
    'per_plate',
    'per_hour',
    'per_km',
    'per_room_night',
    'per_person',
    'package'
);

--
-- Name: refund_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.refund_status AS ENUM (
    'pending',
    'sending',
    'sent',
    'failed',
    'processed'
);

--
-- Name: review_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.review_status AS ENUM (
    'uploading',
    'pending',
    'approved',
    'rejected'
);

--
-- Name: slot_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.slot_status AS ENUM (
    'free',
    'booked',
    'blocked'
);

--
-- Name: vendor_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.vendor_status AS ENUM (
    'draft',
    'pending',
    'approved',
    'rejected',
    'on_hold'
);

--
-- Name: admin_audit_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_audit_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_log is append-only (attempted %).', TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

--
-- Name: admin_ops_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_ops_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

--
-- Name: booking_actor_kind(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_actor_kind() RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT COALESCE(NULLIF(current_setting('eventseva.actor_kind', true), ''), 'system')
$$;

--
-- Name: booking_charge_touch(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_charge_touch() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE bookings SET updated_at = now() WHERE id = NEW.booking_id;
  END IF;
  RETURN NULL;
END $$;

--
-- Name: booking_state_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_state_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  disputed boolean;
BEGIN
  disputed := TG_OP = 'UPDATE' AND NEW.status IN ('confirmed', 'completed')
    AND EXISTS (SELECT 1 FROM booking_charges c WHERE c.booking_id = NEW.id AND c.status = 'disputed');
  NEW.state := booking_state_of(NEW.status, NEW.fulfilment, disputed);
  IF TG_OP = 'INSERT' OR OLD.state IS DISTINCT FROM NEW.state THEN
    -- OLD.state is NULL only while existing rows are filled in by this migration.
    IF NOT (TG_OP = 'UPDATE' AND OLD.state IS NULL) AND NOT EXISTS (
      SELECT 1 FROM booking_state_moves m
       WHERE m.from_state IS NOT DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.state END) AND m.to_state = NEW.state
    ) THEN
      RAISE EXCEPTION 'booking % cannot move from % to %', NEW.id, CASE WHEN TG_OP = 'INSERT' THEN 'new' ELSE OLD.state::text END, NEW.state
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_state_move';
    END IF;
  END IF;
  RETURN NEW;
END $$;

--
-- Name: booking_state_log(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_state_log() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (OLD.state IS NOT NULL AND OLD.state IS DISTINCT FROM NEW.state) THEN
    INSERT INTO booking_state_history (booking_id, from_state, to_state, status, fulfilment, actor_kind, actor_id, reason, request_id)
    VALUES (NEW.id, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.state END, NEW.state, NEW.status, NEW.fulfilment,
            booking_actor_kind(), NULLIF(current_setting('eventseva.actor_id', true), '')::uuid,
            COALESCE(NULLIF(current_setting('eventseva.reason', true), ''),
                     CASE WHEN NEW.state IN ('cancelled', 'expired') THEN NEW.cancel_reason END),
            NULLIF(current_setting('eventseva.request_id', true), ''));
  END IF;
  RETURN NULL;
END $$;

--
-- Name: booking_state_of(public.booking_status, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_state_of(s public.booking_status, f text, disputed boolean) RETURNS public.booking_state
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE
    WHEN s = 'requested' THEN 'pending_vendor'
    WHEN s = 'accepted' THEN 'awaiting_payment'
    WHEN s IN ('rejected', 'cancelled_by_customer', 'cancelled_by_vendor') THEN 'cancelled'
    WHEN s = 'expired' THEN 'expired'
    WHEN disputed THEN 'disputed'
    WHEN s = 'completed' THEN 'completed'
    WHEN f IN ('dispatched', 'delivered', 'in_progress') THEN 'in_progress'
    WHEN f IN ('return_pending', 'closed') THEN 'return_pending'
    ELSE 'confirmed'
  END::booking_state
$$;

--
-- Name: categories_one_level(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.categories_one_level() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: damage_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.damage_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

--
-- Name: vendor_expenses_booking_owner(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.vendor_expenses_booking_owner() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.booking_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = NEW.booking_id AND b.vendor_id = NEW.vendor_id) THEN
    RAISE EXCEPTION 'expense % cannot be attached to booking %, which is not this vendor''s', NEW.id, NEW.booking_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

--
-- Name: vendor_finance_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.vendor_finance_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % on % is not allowed; add a new row instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

--
-- Name: admin_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_audit_log (
    id bigint NOT NULL,
    admin_id uuid NOT NULL,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id text NOT NULL,
    before jsonb,
    after jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    request_id text DEFAULT NULLIF(current_setting('eventseva.request_id'::text, true), ''::text)
);

--
-- Name: TABLE admin_audit_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.admin_audit_log IS 'Every admin action (approve, refund, block, export …) with who, when, and the before/after values.';

--
-- Name: admin_audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: admin_audit_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_audit_log_id_seq OWNED BY public.admin_audit_log.id;

--
-- Name: admin_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    totp_secret text NOT NULL,
    role public.admin_role NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    failed_logins integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    tokens_valid_after timestamp with time zone,
    totp_last_step bigint,
    recovery_codes text[] DEFAULT '{}'::text[] NOT NULL,
    step_up_until timestamp with time zone,
    step_up_session bigint
);

--
-- Name: TABLE admin_users; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.admin_users IS 'EventSeva team logins for the admin panel: email, scrypt password hash, 2FA secret, role, and lockout state.';

--
-- Name: COLUMN admin_users.totp_secret; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_users.totp_secret IS '2FA secret, encrypted with BANK_DETAILS_KEY (v1:…); old plain rows are encrypted at the next login';

--
-- Name: COLUMN admin_users.totp_last_step; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_users.totp_last_step IS 'Time step of the last 2FA code accepted; older or equal steps are refused';

--
-- Name: COLUMN admin_users.recovery_codes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_users.recovery_codes IS 'HMAC hashes of unused one-time recovery codes; a used code is removed';

--
-- Name: COLUMN admin_users.step_up_until; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_users.step_up_until IS 'Money and personal-data actions need no new 2FA code until this time (5 minutes after one)';

--
-- Name: COLUMN admin_users.step_up_session; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.admin_users.step_up_session IS 'The login (token issue time, ms) the window belongs to: another login never inherits it';

--
-- Name: availability; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.availability (
    vendor_id uuid NOT NULL,
    day date NOT NULL,
    slot text DEFAULT 'full'::text NOT NULL,
    status public.slot_status DEFAULT 'free'::public.slot_status NOT NULL,
    booking_id uuid,
    CONSTRAINT availability_slot_check CHECK ((slot = ANY (ARRAY['full'::text, 'day'::text, 'night'::text])))
);

--
-- Name: TABLE availability; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.availability IS 'Busy slots on a vendor''s calendar: booked (held by an accepted booking) or blocked by the vendor. Free days have no row.';

--
-- Name: booking_addons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_addons (
    booking_id uuid NOT NULL,
    addon_id uuid NOT NULL,
    price_paise integer NOT NULL,
    request_note text,
    status text NOT NULL,
    decided_at timestamp with time zone,
    CONSTRAINT booking_addons_status_check CHECK ((status = ANY (ARRAY['included'::text, 'pending_approval'::text, 'approved'::text, 'declined'::text])))
);

--
-- Name: TABLE booking_addons; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_addons IS 'Extras chosen with a booking, at the price agreed; ones needing approval are approved or declined when the vendor accepts';

--
-- Name: booking_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_changes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    requested_by uuid NOT NULL,
    new_starts_at timestamp with time zone,
    new_ends_at timestamp with time zone,
    new_qty integer,
    price_diff_paise integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'requested'::text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    CONSTRAINT booking_changes_kind_check CHECK ((kind = ANY (ARRAY['extension'::text, 'reschedule'::text, 'quantity'::text]))),
    CONSTRAINT booking_changes_status_check CHECK ((status = ANY (ARRAY['requested'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))
);

--
-- Name: TABLE booking_changes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_changes IS 'Requests to extend, reschedule or change the quantity of a booking; one open at a time';

--
-- Name: booking_charges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_charges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    description text NOT NULL,
    qty numeric DEFAULT 1 NOT NULL,
    amount_paise integer NOT NULL,
    status text DEFAULT 'proposed'::text NOT NULL,
    from_deposit boolean DEFAULT false NOT NULL,
    evidence_ids text[] DEFAULT '{}'::text[] NOT NULL,
    created_by uuid NOT NULL,
    decided_by uuid,
    decision_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    booking_line_id uuid,
    CONSTRAINT booking_charges_amount_paise_check CHECK ((amount_paise > 0)),
    CONSTRAINT booking_charges_kind_check CHECK ((kind = ANY (ARRAY['extra_km'::text, 'extra_hours'::text, 'late_return'::text, 'waiting'::text, 'toll'::text, 'parking'::text, 'fuel'::text, 'damage'::text, 'missing'::text, 'cleaning'::text, 'extension'::text, 'guest_change'::text, 'other'::text]))),
    CONSTRAINT booking_charges_status_check CHECK ((status = ANY (ARRAY['proposed'::text, 'accepted'::text, 'disputed'::text, 'waived'::text, 'resolved'::text])))
);

--
-- Name: TABLE booking_charges; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_charges IS 'Extra charges after the service (km, hours, late return, damage …): proposed by the vendor, accepted or disputed by the customer, decided by an admin in a dispute';

--
-- Name: COLUMN booking_charges.booking_line_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.booking_charges.booking_line_id IS 'The booking line this charge is for. NULL on rows written before 2026-12-13, which no reconciliation counts.';

--
-- Name: booking_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_events (
    id bigint NOT NULL,
    booking_id uuid NOT NULL,
    event text NOT NULL,
    actor_id uuid,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE booking_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_events IS 'Audit trail of every state change on a booking (who, when, what)';

--
-- Name: booking_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.booking_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: booking_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.booking_events_id_seq OWNED BY public.booking_events.id;

--
-- Name: booking_inspections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_inspections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    phase text NOT NULL,
    readings jsonb DEFAULT '{}'::jsonb NOT NULL,
    notes text,
    photo_ids text[] DEFAULT '{}'::text[] NOT NULL,
    recorded_by uuid NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    customer_ack text,
    customer_note text,
    acked_at timestamp with time zone,
    confirmed_by text,
    CONSTRAINT booking_inspections_confirmed_by_check CHECK ((confirmed_by = 'code'::text)),
    CONSTRAINT booking_inspections_customer_ack_check CHECK ((customer_ack = ANY (ARRAY['agreed'::text, 'disputed'::text]))),
    CONSTRAINT booking_inspections_phase_check CHECK ((phase = ANY (ARRAY['handover'::text, 'return'::text, 'dispatch'::text, 'delivery'::text, 'pickup'::text])))
);

--
-- Name: TABLE booking_inspections; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_inspections IS 'Condition at handover and return (odometer, fuel, damage, counts, photos) and the customer''s agreement or dispute';

--
-- Name: COLUMN booking_inspections.confirmed_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.booking_inspections.confirmed_by IS 'code: the customer gave the vendor their handover code, so this record counts as agreed';

--
-- Name: booking_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    inventory_item_id uuid NOT NULL,
    qty integer NOT NULL,
    unit_paise integer NOT NULL,
    deposit_paise integer DEFAULT 0 NOT NULL,
    dispatched_qty integer DEFAULT 0 NOT NULL,
    returned_qty integer DEFAULT 0 NOT NULL,
    damaged_qty integer DEFAULT 0 NOT NULL,
    missing_qty integer DEFAULT 0 NOT NULL,
    item_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    damage_paise integer DEFAULT 0 NOT NULL,
    missing_paise integer DEFAULT 0 NOT NULL,
    loaded_qty integer DEFAULT 0 NOT NULL,
    delivered_qty integer DEFAULT 0 NOT NULL,
    note text,
    verified_at timestamp with time zone,
    dispatch_condition text,
    dispatch_note text,
    CONSTRAINT booking_lines_check CHECK ((((returned_qty + damaged_qty) + missing_qty) <= dispatched_qty)),
    CONSTRAINT booking_lines_damage_paise_check CHECK ((damage_paise >= 0)),
    CONSTRAINT booking_lines_damaged_qty_check CHECK ((damaged_qty >= 0)),
    CONSTRAINT booking_lines_delivered_qty_check CHECK ((delivered_qty >= 0)),
    CONSTRAINT booking_lines_dispatch_condition_check CHECK ((dispatch_condition = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text]))),
    CONSTRAINT booking_lines_dispatch_note_check CHECK (((dispatch_note IS NULL) OR (length(dispatch_note) <= 500))),
    CONSTRAINT booking_lines_dispatched_qty_check CHECK ((dispatched_qty >= 0)),
    CONSTRAINT booking_lines_flow_check CHECK (((loaded_qty <= qty) AND (dispatched_qty <= loaded_qty) AND (delivered_qty <= dispatched_qty))),
    CONSTRAINT booking_lines_loaded_qty_check CHECK ((loaded_qty >= 0)),
    CONSTRAINT booking_lines_missing_paise_check CHECK ((missing_paise >= 0)),
    CONSTRAINT booking_lines_missing_qty_check CHECK ((missing_qty >= 0)),
    CONSTRAINT booking_lines_note_check CHECK ((length(note) <= 500)),
    CONSTRAINT booking_lines_qty_check CHECK ((qty > 0)),
    CONSTRAINT booking_lines_returned_qty_check CHECK ((returned_qty >= 0))
);

--
-- Name: TABLE booking_lines; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_lines IS 'Items a rental booking takes from stock and their trip: loaded → dispatched → delivered → returned / damaged / missing, then verified';

--
-- Name: COLUMN booking_lines.item_snapshot; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.booking_lines.item_snapshot IS 'Item name, unit, quality, condition and charges as booked; later listing edits never change it';

--
-- Name: COLUMN booking_lines.dispatch_condition; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.booking_lines.dispatch_condition IS 'The condition these units were in when they left the yard; the "before" a damage report is argued against';

--
-- Name: COLUMN booking_lines.dispatch_note; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.booking_lines.dispatch_note IS 'Defects the item already had at dispatch, written down so they are not charged for later';

--
-- Name: booking_state_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_state_history (
    id bigint NOT NULL,
    booking_id uuid NOT NULL,
    from_state public.booking_state,
    to_state public.booking_state NOT NULL,
    status public.booking_status NOT NULL,
    fulfilment text NOT NULL,
    actor_kind text NOT NULL,
    actor_id uuid,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    request_id text,
    CONSTRAINT booking_state_history_actor_kind_check CHECK ((actor_kind = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'system'::text, 'gateway'::text])))
);

--
-- Name: TABLE booking_state_history; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_state_history IS 'Every booking state change: from, to, who (customer, vendor, admin, system job or payment gateway) and why';

--
-- Name: booking_state_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.booking_state_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: booking_state_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.booking_state_history_id_seq OWNED BY public.booking_state_history.id;

--
-- Name: booking_state_moves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_state_moves (
    from_state public.booking_state,
    to_state public.booking_state NOT NULL
);

--
-- Name: TABLE booking_state_moves; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_state_moves IS 'The booking state machine: every allowed move (from_state NULL = a new booking)';

--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    service_id uuid,
    package_id uuid,
    day date NOT NULL,
    slot text DEFAULT 'full'::text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    amount_paise integer NOT NULL,
    advance_paise integer NOT NULL,
    commission_paise integer NOT NULL,
    status public.booking_status DEFAULT 'requested'::public.booking_status NOT NULL,
    respond_by timestamp with time zone NOT NULL,
    cancel_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    pay_by timestamp with time zone,
    refund_paise integer DEFAULT 0 NOT NULL,
    discount_paise integer DEFAULT 0 NOT NULL,
    payout_deduction_paise integer DEFAULT 0 NOT NULL,
    progress text,
    progress_at timestamp with time zone,
    eta_at timestamp with time zone,
    reminder_sent_at timestamp with time zone,
    booking_type text DEFAULT 'slot'::text NOT NULL,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    occupy_from timestamp with time zone,
    occupy_until timestamp with time zone,
    return_due_at timestamp with time zone,
    snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    cancellation_policy jsonb,
    tax_paise integer DEFAULT 0 NOT NULL,
    deposit_paise integer DEFAULT 0 NOT NULL,
    charges_paise integer DEFAULT 0 NOT NULL,
    fulfilment text DEFAULT 'scheduled'::text NOT NULL,
    actual_start_at timestamp with time zone,
    actual_end_at timestamp with time zone,
    idempotency_key text,
    deposit_settled_at timestamp with time zone,
    group_id uuid,
    state public.booking_state NOT NULL,
    pay_mode text DEFAULT 'online'::text NOT NULL,
    overdue_reminded_at timestamp with time zone,
    commission_rule_id uuid,
    CONSTRAINT bookings_check CHECK (((service_id IS NOT NULL) OR (package_id IS NOT NULL))),
    CONSTRAINT bookings_deposit_paise_check CHECK ((deposit_paise >= 0)),
    CONSTRAINT bookings_discount_paise_check CHECK ((discount_paise >= 0)),
    CONSTRAINT bookings_fulfilment_check CHECK ((fulfilment = ANY (ARRAY['scheduled'::text, 'preparing'::text, 'assigned'::text, 'ready'::text, 'dispatched'::text, 'delivered'::text, 'in_progress'::text, 'return_pending'::text, 'closed'::text]))),
    CONSTRAINT bookings_pay_mode_check CHECK ((pay_mode = ANY (ARRAY['online'::text, 'cash'::text]))),
    CONSTRAINT bookings_payout_deduction_paise_check CHECK ((payout_deduction_paise >= 0)),
    CONSTRAINT bookings_progress_check CHECK ((progress = ANY (ARRAY['on_the_way'::text, 'reached'::text]))),
    CONSTRAINT bookings_quantity_check CHECK ((quantity > 0)),
    CONSTRAINT bookings_slot_check CHECK ((slot = ANY (ARRAY['full'::text, 'day'::text, 'night'::text]))),
    CONSTRAINT bookings_tax_paise_check CHECK ((tax_paise >= 0)),
    CONSTRAINT bookings_time_order CHECK (((ends_at IS NULL) OR (ends_at > starts_at)))
);

--
-- Name: TABLE bookings; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.bookings IS 'One vendor booked for one event and slot. requested → accepted → confirmed (advance paid) → completed; money in paise, priced by the server.';

--
-- Name: COLUMN bookings.progress; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.progress IS 'Event day: on_the_way (with eta_at) or reached, set by the vendor';

--
-- Name: COLUMN bookings.reminder_sent_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.reminder_sent_at IS 'When the day-before reminder went to both sides';

--
-- Name: COLUMN bookings.starts_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.starts_at IS 'When the service starts (pickup, dispatch, appointment); ends_at when it ends or is due back';

--
-- Name: COLUMN bookings.occupy_from; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.occupy_from IS 'Resources are held from occupy_from to occupy_until: the service time plus setup, dismantling, cleaning and turnaround buffers';

--
-- Name: COLUMN bookings.snapshot; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.snapshot IS 'Immutable copy of what was agreed: rules, pricing, the itemised quote, answers, add-ons and attributes';

--
-- Name: COLUMN bookings.cancellation_policy; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.cancellation_policy IS 'Refund tiers agreed at booking time; later policy changes never apply to this booking';

--
-- Name: COLUMN bookings.deposit_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.deposit_paise IS 'Refundable security deposit; kept apart from booking revenue';

--
-- Name: COLUMN bookings.charges_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.charges_paise IS 'Accepted extra charges (overtime, extra km, damage …) on top of amount_paise';

--
-- Name: COLUMN bookings.fulfilment; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.fulfilment IS 'Progress after confirmation. Rentals: scheduled → preparing → dispatched → delivered → return_pending → closed (returned and verified). Others: scheduled → assigned → ready → in_progress → return_pending → closed';

--
-- Name: COLUMN bookings.deposit_settled_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.deposit_settled_at IS 'When agreed charges were taken from the security deposit and the rest refunded; rentals complete only after this';

--
-- Name: COLUMN bookings.group_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.group_id IS 'The checkout this booking was made in, with the others booked at the same time';

--
-- Name: COLUMN bookings.state; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.state IS 'Lifecycle state, set by the database from status, fulfilment and disputed charges; see booking_state_moves';

--
-- Name: COLUMN bookings.pay_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.pay_mode IS 'online: advance, balance and deposit through Razorpay. cash: everything is paid to the vendor in person; confirmed when the vendor accepts';

--
-- Name: COLUMN bookings.overdue_reminded_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.overdue_reminded_at IS 'Last time both sides were reminded that the return is late; null until the first reminder';

--
-- Name: COLUMN bookings.commission_rule_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.bookings.commission_rule_id IS 'The commission_rules row this booking''s commission_paise was computed from. Written once, at creation; null for bookings made before Phase G';

--
-- Name: broadcast_recipients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.broadcast_recipients (
    broadcast_id uuid NOT NULL,
    user_id uuid NOT NULL,
    notification_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: broadcasts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.broadcasts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title_en text NOT NULL,
    title_hi text NOT NULL,
    body_en text NOT NULL,
    body_hi text NOT NULL,
    audience text NOT NULL,
    city_ids integer[] DEFAULT '{}'::integer[] NOT NULL,
    category_ids integer[] DEFAULT '{}'::integer[] NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    scheduled_at timestamp with time zone,
    recipients integer DEFAULT 0 NOT NULL,
    sent_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT broadcasts_audience_check CHECK ((audience = ANY (ARRAY['customers'::text, 'vendors'::text]))),
    CONSTRAINT broadcasts_body_en_check CHECK (((length(btrim(body_en)) >= 3) AND (length(btrim(body_en)) <= 500))),
    CONSTRAINT broadcasts_body_hi_check CHECK (((length(btrim(body_hi)) >= 3) AND (length(btrim(body_hi)) <= 500))),
    CONSTRAINT broadcasts_recipients_check CHECK ((recipients >= 0)),
    CONSTRAINT broadcasts_scheduled_has_time CHECK (((status <> 'scheduled'::text) OR (scheduled_at IS NOT NULL))),
    CONSTRAINT broadcasts_sent_has_time CHECK (((status = 'sent'::text) = (sent_at IS NOT NULL))),
    CONSTRAINT broadcasts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'sending'::text, 'sent'::text, 'cancelled'::text]))),
    CONSTRAINT broadcasts_title_en_check CHECK (((length(btrim(title_en)) >= 3) AND (length(btrim(title_en)) <= 80))),
    CONSTRAINT broadcasts_title_hi_check CHECK (((length(btrim(title_hi)) >= 3) AND (length(btrim(title_hi)) <= 80)))
);

--
-- Name: capacity_holds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.capacity_holds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pool_key text NOT NULL,
    vendor_id uuid NOT NULL,
    booking_id uuid,
    qty integer NOT NULL,
    period tstzrange NOT NULL,
    status text NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    until_returned boolean DEFAULT false NOT NULL,
    note text,
    released_at timestamp with time zone,
    CONSTRAINT capacity_holds_note_check CHECK ((length(note) <= 200)),
    CONSTRAINT capacity_holds_owner_check CHECK (((booking_id IS NOT NULL) OR (note IS NOT NULL))),
    CONSTRAINT capacity_holds_qty_check CHECK ((qty > 0)),
    CONSTRAINT capacity_holds_status_check CHECK ((status = ANY (ARRAY['hold'::text, 'active'::text, 'released'::text, 'expired'::text])))
);

--
-- Name: TABLE capacity_holds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.capacity_holds IS 'Quantities taken from a pool for a time (item:<id> stock, staff:<kind> head-count, guests:<service> per day); checked under an advisory lock';

--
-- Name: COLUMN capacity_holds.until_returned; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.capacity_holds.until_returned IS 'Stock dispatched and not yet checked back in: blocks the pool past the end of its period';

--
-- Name: COLUMN capacity_holds.note; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.capacity_holds.note IS 'A vendor''s own block (no booking): why the stock is unavailable';

--
-- Name: COLUMN capacity_holds.released_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.capacity_holds.released_at IS 'When this hold stopped blocking the pool. Backfilled to created_at for holds released before 2026-11-20, so an old row does not claim to be live';

--
-- Name: cash_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    amount_paise integer NOT NULL,
    note text,
    recorded_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cash_receipts_amount_paise_check CHECK ((amount_paise > 0)),
    CONSTRAINT cash_receipts_kind_check CHECK ((kind = ANY (ARRAY['advance'::text, 'balance'::text, 'deposit'::text, 'deposit_return'::text, 'refund'::text]))),
    CONSTRAINT cash_receipts_note_check CHECK ((length(note) <= 300))
);

--
-- Name: TABLE cash_receipts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.cash_receipts IS 'Cash the vendor took from the customer (advance, balance, deposit) or gave back (deposit_return, refund), as the vendor recorded it; the customer is told each time';

--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id integer NOT NULL,
    slug text NOT NULL,
    name_en text NOT NULL,
    name_hi text NOT NULL,
    icon text NOT NULL,
    default_unit public.pricing_unit NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    booking_type text DEFAULT 'slot'::text NOT NULL,
    group_key text DEFAULT 'other'::text NOT NULL,
    template jsonb DEFAULT '{}'::jsonb NOT NULL,
    parent_id integer,
    image_url text,
    CONSTRAINT categories_booking_type_check CHECK ((booking_type = ANY (ARRAY['slot'::text, 'time_window'::text, 'rental'::text, 'per_person'::text, 'staffing'::text, 'appointment'::text, 'transport'::text, 'quote'::text]))),
    CONSTRAINT categories_group_key_check CHECK ((group_key = ANY (ARRAY['wedding'::text, 'entertainment'::text, 'catering'::text, 'transport'::text, 'wedding_services'::text, 'other'::text]))),
    CONSTRAINT categories_image_url_check CHECK (((image_url IS NULL) OR (image_url ~ '^https://'::text))),
    CONSTRAINT categories_not_self CHECK (((parent_id IS NULL) OR (parent_id <> id)))
);

--
-- Name: TABLE categories; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.categories IS 'Service types (DJ & Sound, Cook & Catering …), managed by super admins. Hidden instead of deleted.';

--
-- Name: COLUMN categories.booking_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.categories.booking_type IS 'How new services in this category are booked (slot, time_window, rental, per_person, staffing, appointment, transport, quote)';

--
-- Name: COLUMN categories.template; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.categories.template IS 'Vendor attributes, customer questions and default rules for this kind of service; checked by checkTemplate()';

--
-- Name: categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.categories_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.categories_id_seq OWNED BY public.categories.id;

--
-- Name: checkouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checkouts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_id uuid NOT NULL,
    event_id uuid NOT NULL,
    idempotency_key text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE checkouts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.checkouts IS 'One customer action that booked several services (possibly several vendors) at once';

--
-- Name: cities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cities (
    id integer NOT NULL,
    name text NOT NULL,
    state text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    name_hi text NOT NULL
);

--
-- Name: TABLE cities; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.cities IS 'Cities EventSeva works in (English and Hindi names). New cities start hidden.';

--
-- Name: cities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.cities_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: cities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.cities_id_seq OWNED BY public.cities.id;

--
-- Name: city_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.city_categories (
    city_id integer NOT NULL,
    category_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: commission_dues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.commission_dues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    amount_paise integer NOT NULL,
    remaining_paise integer NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    reference text,
    settled_by uuid,
    settled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT commission_dues_amount_paise_check CHECK ((amount_paise > 0)),
    CONSTRAINT commission_dues_check CHECK ((remaining_paise <= amount_paise)),
    CONSTRAINT commission_dues_check1 CHECK (((status = 'open'::text) = (settled_at IS NULL))),
    CONSTRAINT commission_dues_check2 CHECK (((status <> 'settled'::text) OR (remaining_paise = 0))),
    CONSTRAINT commission_dues_reference_check CHECK ((length(reference) <= 200)),
    CONSTRAINT commission_dues_remaining_paise_check CHECK ((remaining_paise >= 0)),
    CONSTRAINT commission_dues_status_check CHECK ((status = ANY (ARRAY['open'::text, 'settled'::text, 'waived'::text])))
);

--
-- Name: TABLE commission_dues; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.commission_dues IS 'EventSeva commission on completed cash bookings, owed by the vendor: taken from their next online payouts, or settled / waived by finance';

--
-- Name: COLUMN commission_dues.reference; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.commission_dues.reference IS 'How it was settled: a payout id, a UPI/bank reference from finance, or the reason it was waived';

--
-- Name: commission_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.commission_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scope text NOT NULL,
    category_id integer,
    vendor_id uuid,
    kind text NOT NULL,
    percent numeric(5,2),
    fixed_paise integer,
    effective_from timestamp with time zone NOT NULL,
    effective_to timestamp with time zone,
    note text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    scope_key text GENERATED ALWAYS AS (
CASE scope
    WHEN 'platform'::text THEN 'platform'::text
    WHEN 'category'::text THEN ('category:'::text || category_id)
    ELSE ('vendor:'::text || vendor_id)
END) STORED,
    CONSTRAINT commission_rules_fixed_paise_check CHECK (((fixed_paise >= 0) AND (fixed_paise <= 100000000))),
    CONSTRAINT commission_rules_kind_check CHECK ((kind = ANY (ARRAY['percent'::text, 'fixed'::text]))),
    CONSTRAINT commission_rules_kind_value CHECK ((((kind = 'percent'::text) AND (percent IS NOT NULL) AND (fixed_paise IS NULL)) OR ((kind = 'fixed'::text) AND (fixed_paise IS NOT NULL) AND (percent IS NULL)))),
    CONSTRAINT commission_rules_note_check CHECK (((note IS NULL) OR (length(note) <= 300))),
    CONSTRAINT commission_rules_percent_check CHECK (((percent >= (0)::numeric) AND (percent <= (100)::numeric))),
    CONSTRAINT commission_rules_period CHECK (((effective_to IS NULL) OR (effective_to > effective_from))),
    CONSTRAINT commission_rules_scope_check CHECK ((scope = ANY (ARRAY['platform'::text, 'category'::text, 'vendor'::text]))),
    CONSTRAINT commission_rules_scope_target CHECK ((((scope = 'platform'::text) AND (category_id IS NULL) AND (vendor_id IS NULL)) OR ((scope = 'category'::text) AND (category_id IS NOT NULL) AND (vendor_id IS NULL)) OR ((scope = 'vendor'::text) AND (vendor_id IS NOT NULL) AND (category_id IS NULL))))
);

--
-- Name: TABLE commission_rules; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.commission_rules IS 'What EventSeva charges, by platform, category or vendor, over a period. Most specific wins; two rules for one target can never overlap in time';

--
-- Name: COLUMN commission_rules.effective_to; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.commission_rules.effective_to IS 'Null means until further notice. A rule is never edited in place — it is closed and a new one starts';

--
-- Name: complaints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.complaints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid,
    raised_by uuid NOT NULL,
    subject text NOT NULL,
    details text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    resolution text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT complaints_status_check CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'resolved'::text])))
);

--
-- Name: TABLE complaints; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.complaints IS 'Help & support requests from customers or vendors, optionally about a booking.';

--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    last_message_at timestamp with time zone
);

--
-- Name: TABLE conversations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.conversations IS 'One chat thread per customer and vendor.';

--
-- Name: coupon_cities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupon_cities (
    coupon_id integer NOT NULL,
    city_id integer NOT NULL
);

--
-- Name: TABLE coupon_cities; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.coupon_cities IS 'Cities a coupon is limited to. No rows at all means every city — an empty restriction list restricts nothing';

--
-- Name: coupon_redemptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupon_redemptions (
    id bigint NOT NULL,
    coupon_id integer NOT NULL,
    booking_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    discount_paise integer NOT NULL,
    status text DEFAULT 'applied'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    used_at timestamp with time zone,
    CONSTRAINT coupon_redemptions_discount_paise_check CHECK ((discount_paise > 0)),
    CONSTRAINT coupon_redemptions_status_check CHECK ((status = ANY (ARRAY['applied'::text, 'used'::text, 'released'::text])))
);

--
-- Name: TABLE coupon_redemptions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.coupon_redemptions IS 'A coupon on a booking: applied (held until payment), used (paid) or released (given back).';

--
-- Name: coupon_redemptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.coupon_redemptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: coupon_redemptions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.coupon_redemptions_id_seq OWNED BY public.coupon_redemptions.id;

--
-- Name: coupon_vendors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupon_vendors (
    coupon_id integer NOT NULL,
    vendor_id uuid NOT NULL
);

--
-- Name: TABLE coupon_vendors; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.coupon_vendors IS 'Vendors a coupon is limited to. No rows at all means every vendor';

--
-- Name: coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupons (
    id integer NOT NULL,
    code text NOT NULL,
    title_en text NOT NULL,
    title_hi text NOT NULL,
    discount_type text NOT NULL,
    discount_value integer NOT NULL,
    max_discount_paise integer,
    min_amount_paise integer DEFAULT 0 NOT NULL,
    category_id integer,
    first_booking_only boolean DEFAULT false NOT NULL,
    is_public boolean DEFAULT true NOT NULL,
    max_uses integer,
    per_customer_limit integer DEFAULT 1 NOT NULL,
    valid_from timestamp with time zone DEFAULT now() NOT NULL,
    valid_until timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT coupons_check CHECK (((discount_type <> 'percent'::text) OR (discount_value <= 100))),
    CONSTRAINT coupons_check1 CHECK (((valid_until IS NULL) OR (valid_until > valid_from))),
    CONSTRAINT coupons_code_check CHECK ((code ~ '^[A-Z0-9]{3,20}$'::text)),
    CONSTRAINT coupons_discount_type_check CHECK ((discount_type = ANY (ARRAY['percent'::text, 'flat'::text]))),
    CONSTRAINT coupons_discount_value_check CHECK ((discount_value > 0)),
    CONSTRAINT coupons_max_discount_paise_check CHECK ((max_discount_paise > 0)),
    CONSTRAINT coupons_max_uses_check CHECK ((max_uses > 0)),
    CONSTRAINT coupons_min_amount_paise_check CHECK ((min_amount_paise >= 0)),
    CONSTRAINT coupons_per_customer_limit_check CHECK ((per_customer_limit > 0))
);

--
-- Name: TABLE coupons; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.coupons IS 'Discount codes. EventSeva pays the discount; it lowers the advance paid online, never the vendor''s payout.';

--
-- Name: coupons_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.coupons_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: coupons_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.coupons_id_seq OWNED BY public.coupons.id;

--
-- Name: customer_licences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_licences (
    user_id uuid NOT NULL,
    number_enc text NOT NULL,
    number_last4 text NOT NULL,
    date_of_birth date NOT NULL,
    expires_on date NOT NULL,
    storage_key text,
    status text DEFAULT 'pending'::text NOT NULL,
    reject_reason text,
    verified_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    storage_format text,
    CONSTRAINT customer_licences_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text]))),
    CONSTRAINT customer_licences_storage_format_check CHECK ((storage_format = ANY (ARRAY['jpg'::text, 'jpeg'::text, 'png'::text, 'pdf'::text])))
);

--
-- Name: TABLE customer_licences; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.customer_licences IS 'Driving licence for self-drive cars: number encrypted (BANK_DETAILS_KEY), verified by an admin or by the vendor at handover';

--
-- Name: COLUMN customer_licences.storage_format; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.customer_licences.storage_format IS 'File type of the private licence photo in storage_key (for the expiring view link)';

--
-- Name: damage_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.damage_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    report_id uuid NOT NULL,
    role text NOT NULL,
    photo_id text,
    note text,
    uploaded_by uuid NOT NULL,
    uploaded_role text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT damage_evidence_content_check CHECK (((photo_id IS NOT NULL) OR (note IS NOT NULL))),
    CONSTRAINT damage_evidence_note_check CHECK (((note IS NULL) OR (length(note) <= 2000))),
    CONSTRAINT damage_evidence_photo_id_check CHECK (((photo_id IS NULL) OR (length(photo_id) <= 255))),
    CONSTRAINT damage_evidence_role_check CHECK ((role = ANY (ARRAY['before'::text, 'after'::text, 'support'::text]))),
    CONSTRAINT damage_evidence_uploaded_role_check CHECK ((uploaded_role = ANY (ARRAY['vendor'::text, 'customer'::text, 'admin'::text])))
);

--
-- Name: TABLE damage_evidence; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.damage_evidence IS 'Photos and statements attached to a damage report. Append-only, enforced by a trigger: evidence is added, never replaced or removed';

--
-- Name: damage_report_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.damage_report_events (
    id bigint NOT NULL,
    report_id uuid NOT NULL,
    event text NOT NULL,
    actor_id uuid,
    actor_role text NOT NULL,
    note text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT damage_report_events_actor_role_check CHECK ((actor_role = ANY (ARRAY['vendor'::text, 'customer'::text, 'admin'::text, 'system'::text]))),
    CONSTRAINT damage_report_events_event_check CHECK ((event = ANY (ARRAY['opened'::text, 'comment'::text, 'evidence_added'::text, 'status_changed'::text, 'cost_changed'::text, 'repair_changed'::text, 'responsibility_set'::text, 'escalated'::text, 'resolved'::text, 'withdrawn'::text]))),
    CONSTRAINT damage_report_events_note_check CHECK (((note IS NULL) OR (length(note) <= 2000)))
);

--
-- Name: TABLE damage_report_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.damage_report_events IS 'Everything that has happened to a damage report, in order. Append-only, enforced by a trigger';

--
-- Name: damage_report_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.damage_report_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: damage_report_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.damage_report_events_id_seq OWNED BY public.damage_report_events.id;

--
-- Name: damage_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.damage_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    booking_line_id uuid NOT NULL,
    inventory_item_id uuid,
    kind text NOT NULL,
    qty integer NOT NULL,
    category text NOT NULL,
    description text NOT NULL,
    condition_before text,
    condition_after text,
    estimated_cost_paise integer DEFAULT 0 NOT NULL,
    actual_cost_paise integer,
    expected_qty integer,
    returned_qty integer,
    responsible_party text DEFAULT 'undetermined'::text NOT NULL,
    resolution text,
    repair_status text DEFAULT 'not_required'::text NOT NULL,
    repaired_at timestamp with time zone,
    status text DEFAULT 'open'::text NOT NULL,
    charge_id uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    CONSTRAINT damage_reports_actual_cost_paise_check CHECK (((actual_cost_paise IS NULL) OR ((actual_cost_paise >= 0) AND (actual_cost_paise <= 100000000)))),
    CONSTRAINT damage_reports_category_check CHECK ((category = ANY (ARRAY['broken'::text, 'torn'::text, 'stained'::text, 'burnt'::text, 'scratched'::text, 'part_missing'::text, 'water_damage'::text, 'soiled'::text, 'lost'::text, 'not_returned'::text, 'other'::text]))),
    CONSTRAINT damage_reports_condition_after_check CHECK ((condition_after = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text]))),
    CONSTRAINT damage_reports_condition_before_check CHECK ((condition_before = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text]))),
    CONSTRAINT damage_reports_description_check CHECK (((length(btrim(description)) >= 3) AND (length(btrim(description)) <= 2000))),
    CONSTRAINT damage_reports_estimated_cost_paise_check CHECK (((estimated_cost_paise >= 0) AND (estimated_cost_paise <= 100000000))),
    CONSTRAINT damage_reports_expected_qty_check CHECK (((expected_qty IS NULL) OR (expected_qty >= 0))),
    CONSTRAINT damage_reports_kind_check CHECK ((kind = ANY (ARRAY['damage'::text, 'missing'::text]))),
    CONSTRAINT damage_reports_missing_check CHECK (((kind = 'missing'::text) = ((expected_qty IS NOT NULL) AND (returned_qty IS NOT NULL)))),
    CONSTRAINT damage_reports_qty_check CHECK (((qty >= 1) AND (qty <= 100000))),
    CONSTRAINT damage_reports_repair_kind_check CHECK (((repair_status = 'not_required'::text) OR (kind = 'damage'::text))),
    CONSTRAINT damage_reports_repair_status_check CHECK ((repair_status = ANY (ARRAY['not_required'::text, 'requested'::text, 'in_progress'::text, 'repaired'::text, 'written_off'::text]))),
    CONSTRAINT damage_reports_repaired_check CHECK (((repair_status = 'repaired'::text) = (repaired_at IS NOT NULL))),
    CONSTRAINT damage_reports_resolution_check CHECK (((resolution IS NULL) OR (length(resolution) <= 2000))),
    CONSTRAINT damage_reports_resolved_check CHECK (((status = 'resolved'::text) = (resolved_at IS NOT NULL))),
    CONSTRAINT damage_reports_responsible_party_check CHECK ((responsible_party = ANY (ARRAY['undetermined'::text, 'customer'::text, 'vendor'::text, 'driver'::text, 'shared'::text, 'no_fault'::text]))),
    CONSTRAINT damage_reports_returned_qty_check CHECK (((returned_qty IS NULL) OR (returned_qty >= 0))),
    CONSTRAINT damage_reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'under_review'::text, 'agreed'::text, 'disputed'::text, 'escalated'::text, 'resolved'::text, 'withdrawn'::text])))
);

--
-- Name: TABLE damage_reports; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.damage_reports IS 'One damage incident or one missing-item investigation on one booking line: what happened, what it costs, whose fault (if anyone''s), and how the argument about it ended';

--
-- Name: COLUMN damage_reports.responsible_party; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.damage_reports.responsible_party IS 'Starts undetermined and is only ever moved by a person. Liability is never assigned to the customer automatically';

--
-- Name: COLUMN damage_reports.charge_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.damage_reports.charge_id IS 'The booking_charges row this report produced, if any. A report with no charge is a vendor absorbing the cost, and is still on the item''s record';

--
-- Name: delivery_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'scheduled'::text NOT NULL,
    window_from timestamp with time zone NOT NULL,
    window_to timestamp with time zone NOT NULL,
    address text NOT NULL,
    landmark text,
    lat numeric(9,6),
    lng numeric(9,6),
    contact_name text,
    contact_phone text,
    instructions text,
    driver_id uuid,
    vehicle_id uuid,
    staff_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    assigned_at timestamp with time zone,
    dispatched_at timestamp with time zone,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    failure_reason text,
    attempt integer DEFAULT 1 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT delivery_runs_address_check CHECK (((length(btrim(address)) >= 5) AND (length(btrim(address)) <= 300))),
    CONSTRAINT delivery_runs_assigned_check CHECK (((status = ANY (ARRAY['scheduled'::text, 'cancelled'::text, 'failed'::text])) OR (driver_id IS NOT NULL))),
    CONSTRAINT delivery_runs_attempt_check CHECK (((attempt >= 1) AND (attempt <= 20))),
    CONSTRAINT delivery_runs_contact_name_check CHECK (((contact_name IS NULL) OR (length(contact_name) <= 80))),
    CONSTRAINT delivery_runs_contact_phone_check CHECK (((contact_phone IS NULL) OR (contact_phone ~ '^[6-9][0-9]{9}$'::text))),
    CONSTRAINT delivery_runs_done_check CHECK (((status = 'delivered'::text) = (completed_at IS NOT NULL))),
    CONSTRAINT delivery_runs_failure_check CHECK (((status = 'failed'::text) = (failure_reason IS NOT NULL))),
    CONSTRAINT delivery_runs_failure_reason_check CHECK (((failure_reason IS NULL) OR ((length(failure_reason) >= 3) AND (length(failure_reason) <= 500)))),
    CONSTRAINT delivery_runs_instructions_check CHECK (((instructions IS NULL) OR (length(instructions) <= 1000))),
    CONSTRAINT delivery_runs_kind_check CHECK ((kind = ANY (ARRAY['delivery'::text, 'pickup'::text]))),
    CONSTRAINT delivery_runs_landmark_check CHECK (((landmark IS NULL) OR (length(landmark) <= 120))),
    CONSTRAINT delivery_runs_pin_check CHECK (((lat IS NULL) = (lng IS NULL))),
    CONSTRAINT delivery_runs_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'assigned'::text, 'dispatched'::text, 'out_for_delivery'::text, 'delivered'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT delivery_runs_window_check CHECK ((window_to > window_from))
);

--
-- Name: TABLE delivery_runs; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.delivery_runs IS 'One trip out to a venue or one trip back: the window, the address as given to the driver, who is driving, and how far the trip has got (scheduled → assigned → dispatched → out_for_delivery → delivered, or failed)';

--
-- Name: COLUMN delivery_runs.vendor_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.delivery_runs.vendor_id IS 'The booking''s vendor, copied so a vendor''s schedule does not join every booking they have';

--
-- Name: COLUMN delivery_runs.address; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.delivery_runs.address IS 'Copied from the event when the run is planned; editing the event afterwards must not move the lorry';

--
-- Name: COLUMN delivery_runs.contact_phone; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.delivery_runs.contact_phone IS 'Who the driver rings at the gate. Shown to the assigned driver only, and only while the run is live';

--
-- Name: COLUMN delivery_runs.staff_ids; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.delivery_runs.staff_ids IS 'Helpers riding along, as resources(kind = ''staff''); the driver is driver_id';

--
-- Name: COLUMN delivery_runs.attempt; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.delivery_runs.attempt IS 'Which try this is. A failed run is never edited back to life — a retry is a new row with attempt + 1';

--
-- Name: device_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    fcm_token text NOT NULL,
    platform text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app text DEFAULT 'customer'::text NOT NULL,
    CONSTRAINT device_tokens_app_check CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))
);

--
-- Name: TABLE device_tokens; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.device_tokens IS 'Firebase push tokens, per phone and app (customer or partner).';

--
-- Name: dispute_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dispute_events (
    id bigint NOT NULL,
    dispute_id uuid NOT NULL,
    event text NOT NULL,
    actor_id uuid,
    actor_role text NOT NULL,
    internal boolean DEFAULT false NOT NULL,
    note text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dispute_events_actor_role_check CHECK ((actor_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'system'::text]))),
    CONSTRAINT dispute_events_event_check CHECK ((event = ANY (ARRAY['opened'::text, 'assigned'::text, 'status_changed'::text, 'note'::text, 'evidence_requested'::text, 'evidence_added'::text, 'decided'::text, 'escalated'::text, 'reopened'::text]))),
    CONSTRAINT dispute_events_note_check CHECK (((note IS NULL) OR (length(note) <= 4000)))
);

--
-- Name: TABLE dispute_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.dispute_events IS 'Everything that has happened to a dispute, in order. Append-only, enforced by a trigger; `internal` rows are admin working notes and are never shown to either party';

--
-- Name: dispute_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.dispute_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: dispute_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.dispute_events_id_seq OWNED BY public.dispute_events.id;

--
-- Name: dispute_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dispute_evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    dispute_id uuid NOT NULL,
    role text NOT NULL,
    photo_id text,
    note text,
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dispute_evidence_content CHECK (((photo_id IS NOT NULL) OR (note IS NOT NULL))),
    CONSTRAINT dispute_evidence_note_check CHECK (((note IS NULL) OR (length(note) <= 4000))),
    CONSTRAINT dispute_evidence_photo_id_check CHECK (((photo_id IS NULL) OR (length(photo_id) <= 255))),
    CONSTRAINT dispute_evidence_role_check CHECK ((role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text])))
);

--
-- Name: TABLE dispute_evidence; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.dispute_evidence IS 'Photos and statements attached to a dispute. Append-only: evidence is added, never replaced or removed';

--
-- Name: disputes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.disputes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    charge_id uuid,
    damage_report_id uuid,
    raised_by_role text NOT NULL,
    raised_by uuid,
    subject text NOT NULL,
    details text NOT NULL,
    amount_paise integer,
    status text DEFAULT 'open'::text NOT NULL,
    assigned_to uuid,
    decision text,
    decision_note text,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT disputes_amount_paise_check CHECK (((amount_paise IS NULL) OR ((amount_paise > 0) AND (amount_paise <= 100000000)))),
    CONSTRAINT disputes_decision_check CHECK ((decision = ANY (ARRAY['customer'::text, 'vendor'::text, 'split'::text, 'no_fault'::text]))),
    CONSTRAINT disputes_decision_note_check CHECK (((decision_note IS NULL) OR (length(decision_note) <= 4000))),
    CONSTRAINT disputes_details_check CHECK (((length(btrim(details)) >= 3) AND (length(btrim(details)) <= 4000))),
    CONSTRAINT disputes_kind_check CHECK ((kind = ANY (ARRAY['charge'::text, 'damage'::text, 'service'::text, 'payment'::text, 'other'::text]))),
    CONSTRAINT disputes_raised_by_role_check CHECK ((raised_by_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text]))),
    CONSTRAINT disputes_resolved_check CHECK (((status = ANY (ARRAY['resolved'::text, 'rejected'::text])) = (resolved_at IS NOT NULL))),
    CONSTRAINT disputes_resolved_has_decision CHECK (((status <> 'resolved'::text) OR (decision IS NOT NULL))),
    CONSTRAINT disputes_resolver_check CHECK (((resolved_at IS NULL) = (resolved_by IS NULL))),
    CONSTRAINT disputes_status_check CHECK ((status = ANY (ARRAY['open'::text, 'under_review'::text, 'resolved'::text, 'rejected'::text, 'escalated'::text]))),
    CONSTRAINT disputes_subject_check CHECK (((length(btrim(subject)) >= 3) AND (length(btrim(subject)) <= 200)))
);

--
-- Name: TABLE disputes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.disputes IS 'A case file for an argument about one booking: what it is about, who raised it, who is looking at it, and how it ended. Points at the charge or damage report it concerns rather than copying the money';

--
-- Name: event_budget_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_budget_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    limit_paise bigint,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_budget_categories_limit_paise_check CHECK (((limit_paise IS NULL) OR (limit_paise >= 0))),
    CONSTRAINT event_budget_categories_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 60)))
);

--
-- Name: TABLE event_budget_categories; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.event_budget_categories IS 'Budget headings a customer splits an event under (tent, catering, …). Per event, not global.';

--
-- Name: COLUMN event_budget_categories.limit_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_budget_categories.limit_paise IS 'What the customer means to cap this heading at. NULL means no cap set yet.';

--
-- Name: event_expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    category_id uuid,
    title text NOT NULL,
    estimated_paise bigint DEFAULT 0 NOT NULL,
    actual_paise bigint DEFAULT 0 NOT NULL,
    paid_paise bigint DEFAULT 0 NOT NULL,
    spent_on date,
    vendor_id uuid,
    booking_id uuid,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    receipt_photo_id text,
    CONSTRAINT event_expenses_actual_paise_check CHECK ((actual_paise >= 0)),
    CONSTRAINT event_expenses_estimated_paise_check CHECK ((estimated_paise >= 0)),
    CONSTRAINT event_expenses_note_check CHECK (((note IS NULL) OR (length(note) <= 500))),
    CONSTRAINT event_expenses_paid_paise_check CHECK ((paid_paise >= 0)),
    CONSTRAINT event_expenses_paid_within_actual CHECK ((paid_paise <= GREATEST(actual_paise, estimated_paise))),
    CONSTRAINT event_expenses_receipt_photo_id_check CHECK (((receipt_photo_id IS NULL) OR (length(receipt_photo_id) <= 255))),
    CONSTRAINT event_expenses_title_check CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)))
);

--
-- Name: TABLE event_expenses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.event_expenses IS 'Planned and real spending against an event. A row with booking_id mirrors a real booking and is maintained by the server.';

--
-- Name: COLUMN event_expenses.estimated_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_expenses.estimated_paise IS 'The guess made while planning.';

--
-- Name: COLUMN event_expenses.actual_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_expenses.actual_paise IS 'What it actually came to.';

--
-- Name: COLUMN event_expenses.paid_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_expenses.paid_paise IS 'How much of it has been handed over so far.';

--
-- Name: COLUMN event_expenses.receipt_photo_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_expenses.receipt_photo_id IS 'Cloudinary public id of the receipt photo, in the customer''s own private folder. NULL means none attached.';

--
-- Name: event_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    title text NOT NULL,
    category text,
    due_on date,
    priority text DEFAULT 'normal'::text NOT NULL,
    done_at timestamp with time zone,
    note text,
    sort_order integer DEFAULT 0 NOT NULL,
    reminded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_tasks_category_check CHECK (((category IS NULL) OR (length(category) <= 40))),
    CONSTRAINT event_tasks_note_check CHECK (((note IS NULL) OR (length(note) <= 500))),
    CONSTRAINT event_tasks_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text]))),
    CONSTRAINT event_tasks_title_check CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)))
);

--
-- Name: TABLE event_tasks; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.event_tasks IS 'Checklist for an event: book the tent, confirm the guest list. Owned through its event.';

--
-- Name: COLUMN event_tasks.done_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_tasks.done_at IS 'When it was ticked off. NULL means still pending.';

--
-- Name: COLUMN event_tasks.reminded_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.event_tasks.reminded_at IS 'When a reminder was last sent, so the sweep does not send the same one twice.';

--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_id uuid NOT NULL,
    title text NOT NULL,
    event_type text NOT NULL,
    event_date date NOT NULL,
    city_id integer NOT NULL,
    venue_address text,
    guest_count integer,
    budget_paise integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    venue_lat numeric(9,6),
    venue_lng numeric(9,6),
    venue_landmark text,
    CONSTRAINT events_venue_pin CHECK (((venue_lat IS NULL) = (venue_lng IS NULL)))
);

--
-- Name: TABLE events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.events IS 'A customer''s occasion (wedding, birthday …) that bookings belong to.';

--
-- Name: COLUMN events.venue_lat; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.events.venue_lat IS 'Venue pin (with venue_lng); from the address or the phone''s location';

--
-- Name: COLUMN events.venue_landmark; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.events.venue_landmark IS 'Nearby landmark to help the vendor find the venue';

--
-- Name: featured_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.featured_plans (
    id integer NOT NULL,
    name_en text NOT NULL,
    name_hi text NOT NULL,
    days integer NOT NULL,
    price_paise integer NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT featured_plans_days_check CHECK (((days >= 1) AND (days <= 365))),
    CONSTRAINT featured_plans_price_paise_check CHECK ((price_paise >= 100))
);

--
-- Name: TABLE featured_plans; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.featured_plans IS 'Paid featured-listing plans (days and price) that vendors can buy.';

--
-- Name: featured_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.featured_plans_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: featured_plans_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.featured_plans_id_seq OWNED BY public.featured_plans.id;

--
-- Name: featured_purchases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.featured_purchases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    plan_id integer,
    days integer NOT NULL,
    amount_paise integer DEFAULT 0 NOT NULL,
    razorpay_order_id text,
    razorpay_payment_id text,
    status text DEFAULT 'created'::text NOT NULL,
    granted_by uuid,
    reason text,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    paid_at timestamp with time zone,
    checked_at timestamp with time zone,
    CONSTRAINT featured_purchases_amount_paise_check CHECK ((amount_paise >= 0)),
    CONSTRAINT featured_purchases_days_check CHECK ((days > 0)),
    CONSTRAINT featured_purchases_status_check CHECK ((status = ANY (ARRAY['created'::text, 'paid'::text, 'granted'::text])))
);

--
-- Name: TABLE featured_purchases; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.featured_purchases IS 'Each featured purchase or free grant, with its Razorpay payment and the period it covers.';

--
-- Name: COLUMN featured_purchases.checked_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.featured_purchases.checked_at IS 'Last time the reconciliation job asked the provider about this unpaid order';

--
-- Name: handover_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.handover_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    phase text NOT NULL,
    code_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT handover_codes_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT handover_codes_phase_check CHECK ((phase = ANY (ARRAY['handover'::text, 'delivery'::text, 'return'::text])))
);

--
-- Name: TABLE handover_codes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.handover_codes IS 'One-time codes the customer reads out at a handover, delivery or return; a new one replaces the unused one';

--
-- Name: inspiration_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspiration_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    name_en text NOT NULL,
    name_hi text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inspiration_categories_key_check CHECK ((key ~ '^[a-z][a-z0-9_]{1,30}$'::text)),
    CONSTRAINT inspiration_categories_name_en_check CHECK (((length(btrim(name_en)) >= 1) AND (length(btrim(name_en)) <= 60))),
    CONSTRAINT inspiration_categories_name_hi_check CHECK (((length(btrim(name_hi)) >= 1) AND (length(btrim(name_hi)) <= 60)))
);

--
-- Name: TABLE inspiration_categories; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.inspiration_categories IS 'Headings for the inspiration gallery (mandap, stage, lighting …). Both languages, because the apps are bilingual.';

--
-- Name: inspiration_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspiration_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    category_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    public_id text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    blurhash text,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    is_published boolean DEFAULT false NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inspiration_items_blurhash_check CHECK (((blurhash IS NULL) OR (length(blurhash) <= 100))),
    CONSTRAINT inspiration_items_description_check CHECK (((description IS NULL) OR (length(description) <= 1000))),
    CONSTRAINT inspiration_items_height_check CHECK (((height >= 1) AND (height <= 20000))),
    CONSTRAINT inspiration_items_public_id_check CHECK (((length(public_id) >= 1) AND (length(public_id) <= 255))),
    CONSTRAINT inspiration_items_title_check CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120))),
    CONSTRAINT inspiration_items_width_check CHECK (((width >= 1) AND (width <= 20000)))
);

--
-- Name: TABLE inspiration_items; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.inspiration_items IS 'Gallery pictures with their heading and tags. Written by admins; customers only ever read published rows.';

--
-- Name: COLUMN inspiration_items.is_published; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inspiration_items.is_published IS 'Drafts are invisible to customers. Only an admin route can set this.';

--
-- Name: inspiration_saves; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspiration_saves (
    customer_id uuid NOT NULL,
    item_id uuid NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inspiration_saves_note_check CHECK (((note IS NULL) OR (length(note) <= 500)))
);

--
-- Name: TABLE inspiration_saves; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.inspiration_saves IS 'Pictures a customer kept, with their own note. Owned by the customer; the primary key makes a duplicate save impossible.';

--
-- Name: inventory_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    name text NOT NULL,
    unit text DEFAULT 'piece'::text NOT NULL,
    total_qty integer NOT NULL,
    rent_paise integer DEFAULT 0 NOT NULL,
    rent_per text DEFAULT 'booking'::text NOT NULL,
    deposit_paise integer DEFAULT 0 NOT NULL,
    damage_paise integer DEFAULT 0 NOT NULL,
    min_qty integer DEFAULT 1 NOT NULL,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    category_id uuid,
    description text,
    quality text DEFAULT 'standard'::text NOT NULL,
    quality_label text,
    condition text DEFAULT 'good'::text NOT NULL,
    missing_paise integer DEFAULT 0 NOT NULL,
    max_qty integer,
    min_days integer DEFAULT 1 NOT NULL,
    max_days integer,
    deleted_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    damaged_qty integer DEFAULT 0 NOT NULL,
    maintenance_qty integer DEFAULT 0 NOT NULL,
    repair_qty integer GENERATED ALWAYS AS ((damaged_qty + maintenance_qty)) STORED NOT NULL,
    min_hours integer,
    max_hours integer,
    CONSTRAINT inventory_items_condition_check CHECK ((condition = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text]))),
    CONSTRAINT inventory_items_damage_paise_check CHECK ((damage_paise >= 0)),
    CONSTRAINT inventory_items_damaged_qty_check CHECK ((damaged_qty >= 0)),
    CONSTRAINT inventory_items_days_check CHECK (((max_days IS NULL) OR (max_days >= min_days))),
    CONSTRAINT inventory_items_deleted_inactive CHECK (((deleted_at IS NULL) OR (NOT is_active))),
    CONSTRAINT inventory_items_deposit_paise_check CHECK ((deposit_paise >= 0)),
    CONSTRAINT inventory_items_description_check CHECK ((length(description) <= 1000)),
    CONSTRAINT inventory_items_hours_check CHECK (((max_hours IS NULL) OR (min_hours IS NULL) OR (max_hours >= min_hours))),
    CONSTRAINT inventory_items_hours_only_hourly CHECK (((rent_per = 'hour'::text) OR ((min_hours IS NULL) AND (max_hours IS NULL)))),
    CONSTRAINT inventory_items_maintenance_qty_check CHECK ((maintenance_qty >= 0)),
    CONSTRAINT inventory_items_max_days_check CHECK (((max_days IS NULL) OR ((max_days >= 1) AND (max_days <= 60)))),
    CONSTRAINT inventory_items_max_hours_check CHECK (((max_hours IS NULL) OR ((max_hours >= 1) AND (max_hours <= 720)))),
    CONSTRAINT inventory_items_max_qty_check CHECK (((max_qty IS NULL) OR (max_qty >= 1))),
    CONSTRAINT inventory_items_min_days_check CHECK (((min_days >= 1) AND (min_days <= 60))),
    CONSTRAINT inventory_items_min_hours_check CHECK (((min_hours IS NULL) OR ((min_hours >= 1) AND (min_hours <= 720)))),
    CONSTRAINT inventory_items_min_qty_check CHECK ((min_qty >= 1)),
    CONSTRAINT inventory_items_missing_paise_check CHECK ((missing_paise >= 0)),
    CONSTRAINT inventory_items_out_of_use_check CHECK (((damaged_qty + maintenance_qty) <= total_qty)),
    CONSTRAINT inventory_items_quality_check CHECK ((quality = ANY (ARRAY['basic'::text, 'standard'::text, 'premium'::text, 'custom'::text]))),
    CONSTRAINT inventory_items_quality_label_check CHECK ((length(quality_label) <= 30)),
    CONSTRAINT inventory_items_rent_paise_check CHECK ((rent_paise >= 0)),
    CONSTRAINT inventory_items_rent_per_check CHECK ((rent_per = ANY (ARRAY['booking'::text, 'day'::text, 'hour'::text]))),
    CONSTRAINT inventory_items_total_qty_check CHECK ((total_qty >= 0)),
    CONSTRAINT inventory_items_unit_check CHECK (((length(unit) >= 1) AND (length(unit) <= 20)))
);

--
-- Name: TABLE inventory_items; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.inventory_items IS 'Rental stock (plates, chairs, speakers, coolers …): how many exist, how many are in repair, price, deposit and damage charge per unit';

--
-- Name: COLUMN inventory_items.rent_per; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.rent_per IS 'How the rent is counted: per booking (a flat hire), per day, or per hour. Days and hours are both rounded up — a part day is a day, a part hour is an hour.';

--
-- Name: COLUMN inventory_items.quality; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.quality IS 'basic / standard / premium, or custom with quality_label';

--
-- Name: COLUMN inventory_items.condition; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.condition IS 'Listing condition; needs_repair stops new bookings';

--
-- Name: COLUMN inventory_items.missing_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.missing_paise IS 'Charge per unit not returned (0: use damage_paise)';

--
-- Name: COLUMN inventory_items.deleted_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.deleted_at IS 'Removed by the vendor but kept because bookings or stock records point to it';

--
-- Name: COLUMN inventory_items.damaged_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.damaged_qty IS 'Units broken and not bookable: waiting to be repaired or written off';

--
-- Name: COLUMN inventory_items.maintenance_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.maintenance_qty IS 'Units out for cleaning or servicing and expected back; not bookable';

--
-- Name: COLUMN inventory_items.repair_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.repair_qty IS 'Units out of use (damaged + maintenance), never bookable. Generated: write to the two columns it sums';

--
-- Name: COLUMN inventory_items.min_hours; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.min_hours IS 'Shortest hire in hours, for rent_per = hour only. NULL means one hour.';

--
-- Name: COLUMN inventory_items.max_hours; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_items.max_hours IS 'Longest hire in hours, for rent_per = hour only. NULL means no ceiling beyond the booking rules.';

--
-- Name: inventory_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_movements (
    id bigint NOT NULL,
    inventory_item_id uuid NOT NULL,
    booking_id uuid,
    kind text NOT NULL,
    qty integer NOT NULL,
    note text,
    actor_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    bucket text,
    prev_qty integer,
    new_qty integer,
    CONSTRAINT inventory_movements_bucket_check CHECK ((bucket = ANY (ARRAY['total'::text, 'damaged'::text, 'maintenance'::text]))),
    CONSTRAINT inventory_movements_kind_check CHECK ((kind = ANY (ARRAY['dispatch'::text, 'return'::text, 'damaged'::text, 'missing'::text, 'repaired'::text, 'written_off'::text, 'added'::text, 'removed'::text, 'initial'::text, 'maintenance'::text, 'serviced'::text, 'adjusted'::text]))),
    CONSTRAINT inventory_movements_new_qty_check CHECK ((new_qty >= 0)),
    CONSTRAINT inventory_movements_prev_new_check CHECK ((((prev_qty IS NULL) = (new_qty IS NULL)) AND ((prev_qty IS NULL) OR (bucket IS NOT NULL)) AND ((prev_qty IS NULL) OR (abs((new_qty - prev_qty)) = qty)))),
    CONSTRAINT inventory_movements_prev_qty_check CHECK ((prev_qty >= 0)),
    CONSTRAINT inventory_movements_qty_check CHECK ((qty > 0))
);

--
-- Name: TABLE inventory_movements; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.inventory_movements IS 'Every physical change to rental stock — opening count, additions, removals, damage, repair, maintenance, service, write-off, dispatch and return — with the bucket it moved and that bucket either side. Reservations and releases are not duplicated here: capacity_holds already records them';

--
-- Name: COLUMN inventory_movements.note; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_movements.note IS 'Why it moved, in the vendor''s words; required for a manual adjustment';

--
-- Name: COLUMN inventory_movements.bucket; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_movements.bucket IS 'Which stock number moved: total, damaged or maintenance. NULL for dispatch/return, which move units without changing a bucket';

--
-- Name: COLUMN inventory_movements.prev_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_movements.prev_qty IS 'That bucket before the movement (NULL on rows written before 2026-11-20)';

--
-- Name: COLUMN inventory_movements.new_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.inventory_movements.new_qty IS 'That bucket after the movement; always prev_qty ± qty';

--
-- Name: inventory_movements_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.inventory_movements_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: inventory_movements_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.inventory_movements_id_seq OWNED BY public.inventory_movements.id;

--
-- Name: invoice_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_counters (
    series text NOT NULL,
    last integer DEFAULT 0 NOT NULL
);

--
-- Name: TABLE invoice_counters; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invoice_counters IS 'Next invoice number per series (a vendor or EventSeva, per financial year); numbers never repeat or skip';

--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    number text NOT NULL,
    issued_at timestamp with time zone DEFAULT now() NOT NULL,
    data jsonb NOT NULL,
    CONSTRAINT invoices_kind_check CHECK ((kind = ANY (ARRAY['customer'::text, 'commission'::text])))
);

--
-- Name: TABLE invoices; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invoices IS 'Invoices as issued: to the customer in the vendor''s name, and EventSeva''s commission invoice to the vendor';

--
-- Name: item_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid,
    key text,
    name_en text NOT NULL,
    name_hi text NOT NULL,
    examples_en text,
    examples_hi text,
    sort_order integer DEFAULT 100 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT item_categories_check CHECK (((vendor_id IS NULL) = (key IS NOT NULL))),
    CONSTRAINT item_categories_name_en_check CHECK (((length(name_en) >= 2) AND (length(name_en) <= 40))),
    CONSTRAINT item_categories_name_hi_check CHECK (((length(name_hi) >= 1) AND (length(name_hi) <= 40)))
);

--
-- Name: TABLE item_categories; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.item_categories IS 'Groups for rental items: the defaults (tent, furniture, cooking, dining, serving, equipment) and categories vendors add themselves';

--
-- Name: media; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    type public.media_type NOT NULL,
    public_id text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    bytes integer NOT NULL,
    duration_sec integer,
    blurhash text,
    file_hash text NOT NULL,
    is_cover boolean DEFAULT false NOT NULL,
    cover_crop jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    status public.review_status DEFAULT 'uploading'::public.review_status NOT NULL,
    reject_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resource_id uuid,
    addon_id uuid,
    inventory_item_id uuid
);

--
-- Name: TABLE media; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.media IS 'Vendor photos and videos on Cloudinary. Customers see them only after admin approval.';

--
-- Name: COLUMN media.inventory_item_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.media.inventory_item_id IS 'Photo of a rental item (not shown in the vendor gallery)';

--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id bigint NOT NULL,
    conversation_id uuid NOT NULL,
    sender_id uuid,
    body text NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    kind text DEFAULT 'text'::text NOT NULL,
    data jsonb,
    CONSTRAINT messages_body_check CHECK (((length(body) >= 1) AND (length(body) <= 2000))),
    CONSTRAINT messages_kind_check CHECK ((kind = ANY (ARRAY['text'::text, 'booking'::text]))),
    CONSTRAINT messages_sender_for_text CHECK (((kind = 'booking'::text) OR (sender_id IS NOT NULL)))
);

--
-- Name: TABLE messages; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.messages IS 'Chat messages. Phone numbers are masked in the API until a booking between the two is confirmed.';

--
-- Name: COLUMN messages.kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.messages.kind IS 'text = typed by a person; booking = an automatic booking update (data has the details)';

--
-- Name: messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.messages_id_seq OWNED BY public.messages.id;

--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    app text,
    pushed_at timestamp with time zone,
    CONSTRAINT notifications_app_check CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))
);

--
-- Name: TABLE notifications; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.notifications IS 'In-app notifications in the user''s language. pushed_at is set when the push to the phone has gone out.';

--
-- Name: notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.notifications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: notifications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;

--
-- Name: otp_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.otp_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    code_hash text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    ip inet,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sms_sent boolean DEFAULT true NOT NULL
);

--
-- Name: TABLE otp_requests; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.otp_requests IS 'One row per OTP sent. Only an HMAC of the code is stored; attempts and created_at drive the 5-wrong-tries lock and the resend limits.';

--
-- Name: COLUMN otp_requests.sms_sent; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.otp_requests.sms_sent IS 'false when no SMS went out (Play Store reviewer number)';

--
-- Name: packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    title text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    price_paise integer NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    cash_allowed boolean DEFAULT false NOT NULL,
    CONSTRAINT packages_price_paise_check CHECK ((price_paise > 0))
);

--
-- Name: TABLE packages; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.packages IS 'Fixed-price bundles a vendor offers ("Gold: DJ + lights + 5 hours").';

--
-- Name: COLUMN packages.cash_allowed; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.packages.cash_allowed IS 'The vendor accepts cash for this package';

--
-- Name: payment_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    customer_id uuid NOT NULL,
    checkout_id uuid NOT NULL,
    razorpay_order_id text NOT NULL,
    razorpay_payment_id text,
    amount_paise integer NOT NULL,
    currency text DEFAULT 'INR'::text NOT NULL,
    status text DEFAULT 'created'::text NOT NULL,
    checked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    paid_at timestamp with time zone,
    CONSTRAINT payment_orders_amount_paise_check CHECK ((amount_paise > 0)),
    CONSTRAINT payment_orders_currency_check CHECK ((currency = 'INR'::text)),
    CONSTRAINT payment_orders_status_check CHECK ((status = ANY (ARRAY['created'::text, 'paid'::text, 'replaced'::text])))
);

--
-- Name: TABLE payment_orders; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.payment_orders IS 'A Razorpay order paying several bookings of one checkout at once; payments rows with order_group_id are its share per booking';

--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    type public.payment_type NOT NULL,
    amount_paise integer NOT NULL,
    razorpay_order_id text,
    razorpay_payment_id text,
    status public.payment_status DEFAULT 'created'::public.payment_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    paid_at timestamp with time zone,
    razorpay_refund_id text,
    checked_at timestamp with time zone,
    order_group_id uuid,
    CONSTRAINT payments_check CHECK (((type = 'refund'::public.payment_type) = (razorpay_refund_id IS NOT NULL))),
    CONSTRAINT payments_order_check CHECK (((type = 'refund'::public.payment_type) OR (razorpay_order_id IS NOT NULL) OR (order_group_id IS NOT NULL)))
);

--
-- Name: TABLE payments; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.payments IS 'Razorpay orders and payments for booking advances, and refunds (type = refund).';

--
-- Name: COLUMN payments.checked_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.payments.checked_at IS 'Last time the reconciliation job asked the provider about this unpaid order';

--
-- Name: COLUMN payments.order_group_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.payments.order_group_id IS 'Set when this booking was paid as part of one order for its checkout; razorpay_payment_id is then shared';

--
-- Name: payouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payouts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    amount_paise integer NOT NULL,
    release_after timestamp with time zone NOT NULL,
    razorpay_transfer_id text,
    status public.payout_status DEFAULT 'scheduled'::public.payout_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    dues_deducted_paise integer DEFAULT 0 NOT NULL,
    CONSTRAINT payouts_dues_deducted_paise_check CHECK ((dues_deducted_paise >= 0))
);

--
-- Name: TABLE payouts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.payouts IS 'What EventSeva owes a vendor for a completed booking (advance − commission − deductions), and when it was paid.';

--
-- Name: COLUMN payouts.dues_deducted_paise; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.payouts.dues_deducted_paise IS 'Commission owed on cash bookings taken off this payout';

--
-- Name: platform_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.platform_settings (
    id smallint DEFAULT 1 NOT NULL,
    advance_percent integer NOT NULL,
    commission_percent integer NOT NULL,
    cash_dues_limit_paise integer NOT NULL,
    cancellation jsonb NOT NULL,
    platform_name text NOT NULL,
    platform_address text,
    platform_gstin text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT commission_within_advance CHECK ((commission_percent <= advance_percent)),
    CONSTRAINT platform_settings_advance_percent_check CHECK (((advance_percent > 0) AND (advance_percent <= 100))),
    CONSTRAINT platform_settings_cash_dues_limit_paise_check CHECK ((cash_dues_limit_paise >= 0)),
    CONSTRAINT platform_settings_commission_percent_check CHECK (((commission_percent >= 0) AND (commission_percent <= 100))),
    CONSTRAINT platform_settings_id_check CHECK ((id = 1)),
    CONSTRAINT platform_settings_platform_address_check CHECK (((platform_address IS NULL) OR (length(platform_address) <= 300))),
    CONSTRAINT platform_settings_platform_gstin_check CHECK (((platform_gstin IS NULL) OR (platform_gstin ~ '^[0-9A-Z]{15}$'::text))),
    CONSTRAINT platform_settings_platform_name_check CHECK (((length(platform_name) >= 2) AND (length(platform_name) <= 120)))
);

--
-- Name: TABLE platform_settings; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.platform_settings IS 'One row (id = 1): the money and invoice settings super admins can change without a deploy';

--
-- Name: COLUMN platform_settings.cancellation; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.platform_settings.cancellation IS 'Default cancellation policy for categories that do not set their own; bookings keep their own snapshot';

--
-- Name: COLUMN platform_settings.updated_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.platform_settings.updated_by IS 'The admin who last saved; every change is also in admin_audit_log';

--
-- Name: refund_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    dispute_id uuid,
    requested_by_role text NOT NULL,
    requested_by uuid,
    reason text NOT NULL,
    amount_paise integer NOT NULL,
    from_vendor_payout boolean DEFAULT false NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    decision_note text,
    refund_id uuid,
    processed_at timestamp with time zone,
    last_error text,
    idempotency_key text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT refund_requests_amount_paise_check CHECK (((amount_paise > 0) AND (amount_paise <= 100000000))),
    CONSTRAINT refund_requests_decided_check CHECK (((status = 'pending'::text) = (decided_at IS NULL))),
    CONSTRAINT refund_requests_decider_check CHECK (((decided_at IS NULL) = (decided_by IS NULL))),
    CONSTRAINT refund_requests_decision_note_check CHECK (((decision_note IS NULL) OR (length(decision_note) <= 500))),
    CONSTRAINT refund_requests_idempotency_key_check CHECK (((idempotency_key IS NULL) OR ((length(idempotency_key) >= 8) AND (length(idempotency_key) <= 120)))),
    CONSTRAINT refund_requests_processed_check CHECK (((status = 'processed'::text) = (processed_at IS NOT NULL))),
    CONSTRAINT refund_requests_reason_check CHECK (((length(btrim(reason)) >= 3) AND (length(btrim(reason)) <= 500))),
    CONSTRAINT refund_requests_refund_check CHECK (((status <> 'processed'::text) OR (refund_id IS NOT NULL))),
    CONSTRAINT refund_requests_requested_by_role_check CHECK ((requested_by_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text]))),
    CONSTRAINT refund_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'processed'::text, 'failed'::text])))
);

--
-- Name: TABLE refund_requests; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.refund_requests IS 'A request for money back on a booking: who asked, why, how much, who decided, and the queued refund it produced. One live request per booking';

--
-- Name: refunds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refunds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    razorpay_payment_id text NOT NULL,
    amount_paise integer NOT NULL,
    reason text NOT NULL,
    status public.refund_status DEFAULT 'pending'::public.refund_status NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    razorpay_refund_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    processed_at timestamp with time zone,
    CONSTRAINT refunds_amount_paise_check CHECK ((amount_paise > 0))
);

--
-- Name: TABLE refunds; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.refunds IS 'Refund queue: every refund is recorded here first and sent to Razorpay after the booking change commits, with safe retries.';

--
-- Name: COLUMN refunds.reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.refunds.reason IS 'cancellation, late_payment, replaced_order or admin';

--
-- Name: COLUMN refunds.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.refunds.status IS 'pending → sending → sent; failed after too many attempts (raises a system alert)';

--
-- Name: COLUMN refunds.processed_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.refunds.processed_at IS 'When Razorpay said the money reached the customer (refund.processed webhook)';

--
-- Name: reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reservations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    resource_id uuid NOT NULL,
    booking_id uuid,
    period tstzrange NOT NULL,
    status text NOT NULL,
    reason text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reservations_check CHECK (((status <> 'hold'::text) OR (expires_at IS NOT NULL))),
    CONSTRAINT reservations_period_check CHECK ((NOT isempty(period))),
    CONSTRAINT reservations_status_check CHECK ((status = ANY (ARRAY['hold'::text, 'active'::text, 'released'::text, 'expired'::text])))
);

--
-- Name: TABLE reservations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.reservations IS 'Time a resource is taken: a hold (expires), active (booked or blocked by the vendor), then released';

--
-- Name: resources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.resources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    verification text DEFAULT 'not_required'::text NOT NULL,
    reject_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid,
    CONSTRAINT resources_kind_check CHECK ((kind = ANY (ARRAY['vehicle'::text, 'driver'::text, 'staff'::text, 'artist'::text, 'venue'::text, 'equipment'::text, 'crew'::text]))),
    CONSTRAINT resources_status_check CHECK ((status = ANY (ARRAY['active'::text, 'maintenance'::text, 'inactive'::text]))),
    CONSTRAINT resources_verification_check CHECK ((verification = ANY (ARRAY['not_required'::text, 'pending'::text, 'approved'::text, 'rejected'::text, 'suspended'::text])))
);

--
-- Name: TABLE resources; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.resources IS 'Vehicles, drivers, staff, artists, halls and equipment sets that one booking at a time can use; attributes validated per kind in code';

--
-- Name: COLUMN resources.user_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.resources.user_id IS 'For a driver or staff member who logs in: the account they use. NULL means the vendor records this person''s work on their behalf';

--
-- Name: reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    rating smallint NOT NULL,
    comment text,
    vendor_reply text,
    is_hidden boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reviews_rating_check CHECK (((rating >= 1) AND (rating <= 5)))
);

--
-- Name: TABLE reviews; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.reviews IS 'One rating and comment per completed booking, with an optional vendor reply. Hidden reviews do not count in the rating.';

--
-- Name: risk_case_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_case_events (
    id bigint NOT NULL,
    case_id uuid NOT NULL,
    admin_id uuid,
    event text NOT NULL,
    note text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: risk_case_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.risk_case_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: risk_case_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.risk_case_events_id_seq OWNED BY public.risk_case_events.id;

--
-- Name: risk_case_signals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_case_signals (
    case_id uuid NOT NULL,
    signal_id bigint NOT NULL
);

--
-- Name: risk_cases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_cases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    subject_kind text NOT NULL,
    subject_id uuid NOT NULL,
    score integer NOT NULL,
    band text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    assigned_to uuid,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    closed_by uuid,
    resolution text,
    CONSTRAINT risk_cases_band_check CHECK ((band = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text]))),
    CONSTRAINT risk_cases_closed_has_reason CHECK ((((status = ANY (ARRAY['cleared'::text, 'action_taken'::text])) = (closed_at IS NOT NULL)) AND ((closed_at IS NULL) OR ((resolution IS NOT NULL) AND (length(btrim(resolution)) >= 3))))),
    CONSTRAINT risk_cases_score_check CHECK ((score >= 0)),
    CONSTRAINT risk_cases_status_check CHECK ((status = ANY (ARRAY['open'::text, 'investigating'::text, 'cleared'::text, 'action_taken'::text]))),
    CONSTRAINT risk_cases_subject_kind_check CHECK ((subject_kind = ANY (ARRAY['user'::text, 'vendor'::text])))
);

--
-- Name: risk_signals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.risk_signals (
    id bigint NOT NULL,
    subject_kind text NOT NULL,
    subject_id uuid NOT NULL,
    rule text NOT NULL,
    score integer NOT NULL,
    severity text NOT NULL,
    window_from timestamp with time zone NOT NULL,
    window_to timestamp with time zone NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT risk_signals_score_check CHECK (((score > 0) AND (score <= 100))),
    CONSTRAINT risk_signals_severity_check CHECK ((severity = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text]))),
    CONSTRAINT risk_signals_subject_kind_check CHECK ((subject_kind = ANY (ARRAY['user'::text, 'vendor'::text]))),
    CONSTRAINT risk_signals_window CHECK ((window_to > window_from))
);

--
-- Name: risk_signals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.risk_signals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: risk_signals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.risk_signals_id_seq OWNED BY public.risk_signals.id;

--
-- Name: service_addons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_addons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    service_id uuid,
    name text NOT NULL,
    kind text DEFAULT 'extra'::text NOT NULL,
    inclusions text[] DEFAULT '{}'::text[] NOT NULL,
    exclusions text[] DEFAULT '{}'::text[] NOT NULL,
    price_paise integer NOT NULL,
    setup_minutes integer DEFAULT 0 NOT NULL,
    requires_approval boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT service_addons_price_paise_check CHECK ((price_paise >= 0)),
    CONSTRAINT service_addons_setup_minutes_check CHECK ((setup_minutes >= 0))
);

--
-- Name: TABLE service_addons; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.service_addons IS 'Optional extras a vendor offers (car decoration packages, drone, album, makeup trial); custom ones need vendor approval';

--
-- Name: service_bundles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_bundles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid,
    name text NOT NULL,
    description text,
    discount_percent integer DEFAULT 0 NOT NULL,
    items jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    name_hi text,
    description_hi text,
    event_type text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by uuid,
    CONSTRAINT admin_package_is_bilingual CHECK (((vendor_id IS NOT NULL) OR ((name_hi IS NOT NULL) AND (event_type IS NOT NULL)))),
    CONSTRAINT service_bundles_description_check CHECK ((length(description) <= 500)),
    CONSTRAINT service_bundles_description_hi_check CHECK (((description_hi IS NULL) OR (length(description_hi) <= 500))),
    CONSTRAINT service_bundles_discount_percent_check CHECK (((discount_percent >= 0) AND (discount_percent <= 50))),
    CONSTRAINT service_bundles_name_check CHECK (((length(name) >= 2) AND (length(name) <= 80))),
    CONSTRAINT service_bundles_name_hi_check CHECK (((name_hi IS NULL) OR ((length(name_hi) >= 2) AND (length(name_hi) <= 80))))
);

--
-- Name: TABLE service_bundles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.service_bundles IS 'A vendor''s package of several services (e.g. car + decoration): mandatory items, optional discount';

--
-- Name: COLUMN service_bundles.vendor_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_bundles.vendor_id IS 'The vendor who owns this bundle; NULL for an EventSeva package, which may span vendors';

--
-- Name: COLUMN service_bundles.event_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_bundles.event_type IS 'Occasion an EventSeva package is sold for (wedding, birthday …); NULL for vendor bundles';

--
-- Name: COLUMN service_bundles.created_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_bundles.created_by IS 'Admin who created an EventSeva package; vendor bundles leave it NULL';

--
-- Name: service_config_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_config_history (
    id bigint NOT NULL,
    service_id uuid NOT NULL,
    version integer NOT NULL,
    changed_by uuid,
    changes jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE service_config_history; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.service_config_history IS 'Every change a vendor made to a service''s price, rules, questions, plans or event types (bookings keep their own snapshot)';

--
-- Name: service_config_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.service_config_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: service_config_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.service_config_history_id_seq OWNED BY public.service_config_history.id;

--
-- Name: services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    price_paise integer NOT NULL,
    unit public.pricing_unit NOT NULL,
    min_guests integer,
    max_guests integer,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    booking_type text DEFAULT 'slot'::text NOT NULL,
    pricing jsonb DEFAULT '{}'::jsonb NOT NULL,
    rules jsonb DEFAULT '{}'::jsonb NOT NULL,
    attributes jsonb DEFAULT '{}'::jsonb NOT NULL,
    resource_id uuid,
    cash_allowed boolean DEFAULT false NOT NULL,
    questions jsonb DEFAULT '[]'::jsonb NOT NULL,
    event_types text[] DEFAULT '{}'::text[] NOT NULL,
    plans jsonb DEFAULT '[]'::jsonb NOT NULL,
    config_version integer DEFAULT 1 NOT NULL,
    admin_disabled_at timestamp with time zone,
    admin_disabled_reason text,
    CONSTRAINT services_admin_disabled_reason_check CHECK (((admin_disabled_reason IS NULL) OR ((length(admin_disabled_reason) >= 3) AND (length(admin_disabled_reason) <= 500)))),
    CONSTRAINT services_config_version_check CHECK ((config_version >= 1)),
    CONSTRAINT services_plans_check CHECK ((jsonb_typeof(plans) = 'array'::text)),
    CONSTRAINT services_price_paise_check CHECK ((price_paise > 0)),
    CONSTRAINT services_questions_check CHECK ((jsonb_typeof(questions) = 'array'::text))
);

--
-- Name: TABLE services; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.services IS 'What a vendor sells, priced per unit (per event, per plate, per day …). Soft-deleted with is_active.';

--
-- Name: COLUMN services.booking_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.booking_type IS 'Copied from the category when the service is created; old services stay slot';

--
-- Name: COLUMN services.pricing; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.pricing IS 'Pricing model and rates for the engine (fixed, hourly, daily, per_unit, per_person, per_trip, quote)';

--
-- Name: COLUMN services.rules; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.rules IS 'Vendor overrides of the category rule defaults (durations, buffers, quantities, advance, deposit, approval)';

--
-- Name: COLUMN services.resource_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.resource_id IS 'For a service that is one specific resource (a car, a hall): that resource';

--
-- Name: COLUMN services.cash_allowed; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.cash_allowed IS 'The vendor accepts cash for this service: customers may choose to pay the whole booking to the vendor';

--
-- Name: COLUMN services.questions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.questions IS 'The vendor''s own questions for the customer, asked after the category''s (same field format)';

--
-- Name: COLUMN services.event_types; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.event_types IS 'Event types the service is offered for; empty means every event';

--
-- Name: COLUMN services.plans; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.plans IS 'Rate plans: ways to book the service, each with its own pricing (and rule overrides); empty means the service pricing';

--
-- Name: COLUMN services.config_version; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.config_version IS 'Goes up by one with every change to pricing, rules, questions, plans or event types';

--
-- Name: COLUMN services.admin_disabled_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.admin_disabled_at IS 'Set when an admin took the service off the app; the vendor cannot switch it back on';

--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    refresh_token_hash text NOT NULL,
    app text NOT NULL,
    device_name text,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT sessions_app_check CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))
);

--
-- Name: TABLE sessions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.sessions IS 'One row per logged-in device. Holds only a hash of the refresh token; revoked_at ends the session at once (logout, block, token reuse).';

--
-- Name: shortlists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shortlists (
    customer_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE shortlists; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.shortlists IS 'Vendors a customer saved (the heart button).';

--
-- Name: system_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_alerts (
    id bigint NOT NULL,
    kind text NOT NULL,
    message text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by uuid
);

--
-- Name: TABLE system_alerts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.system_alerts IS 'Problems the system raises for the team (e.g. the daily SMS budget running out), shown on the admin dashboard until someone marks them resolved.';

--
-- Name: system_alerts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.system_alerts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: system_alerts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.system_alerts_id_seq OWNED BY public.system_alerts.id;

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    phone text NOT NULL,
    name text,
    city_id integer,
    language text DEFAULT 'en'::text NOT NULL,
    is_blocked boolean DEFAULT false NOT NULL,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    announcements_opt_out boolean DEFAULT false NOT NULL,
    CONSTRAINT users_language_check CHECK ((language = ANY (ARRAY['en'::text, 'hi'::text])))
);

--
-- Name: TABLE users; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.users IS 'Everyone who logs in with a phone number: customers and vendors (a vendor is a user with a row in vendors). Deleted accounts keep the row with the phone replaced, for old bookings.';

--
-- Name: COLUMN users.announcements_opt_out; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.users.announcements_opt_out IS 'Switches off admin broadcasts. Transactional notifications (bookings, payments, handover) are unaffected.';

--
-- Name: vendor_bank_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_bank_accounts (
    vendor_id uuid NOT NULL,
    holder_name text NOT NULL,
    account_enc text NOT NULL,
    account_last4 text NOT NULL,
    ifsc text NOT NULL,
    upi_id text,
    status text DEFAULT 'pending'::text NOT NULL,
    reject_reason text,
    verified_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vendor_bank_accounts_account_last4_check CHECK ((account_last4 ~ '^\d{4}$'::text)),
    CONSTRAINT vendor_bank_accounts_ifsc_check CHECK ((ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'::text)),
    CONSTRAINT vendor_bank_accounts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])))
);

--
-- Name: TABLE vendor_bank_accounts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_bank_accounts IS 'Where payouts go. The account number is AES-256-GCM encrypted (BANK_DETAILS_KEY); only the last 4 digits are readable.';

--
-- Name: vendor_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    doc_type text NOT NULL,
    storage_key text NOT NULL,
    last4 text,
    status public.review_status DEFAULT 'pending'::public.review_status NOT NULL,
    reviewed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    format text DEFAULT 'jpg'::text NOT NULL,
    reject_reason text,
    resource_id uuid,
    CONSTRAINT vendor_documents_doc_type_check CHECK ((doc_type = ANY (ARRAY['aadhaar'::text, 'pan'::text, 'gst'::text, 'shop_photo'::text, 'vehicle_rc'::text, 'vehicle_insurance'::text, 'vehicle_permit'::text, 'vehicle_puc'::text, 'driver_licence'::text, 'police_verification'::text]))),
    CONSTRAINT vendor_documents_last4_check CHECK (((last4 IS NULL) OR (last4 ~ '^\d{4}$'::text)))
);

--
-- Name: TABLE vendor_documents; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_documents IS 'Private ID documents (Aadhaar, PAN, GST, shop photo) for verification; only the last 4 Aadhaar digits are stored.';

--
-- Name: vendor_expense_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_expense_events (
    id bigint NOT NULL,
    expense_id uuid NOT NULL,
    vendor_id uuid NOT NULL,
    event text NOT NULL,
    actor_id uuid,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vendor_expense_events_event_check CHECK ((event = ANY (ARRAY['recorded'::text, 'changed'::text, 'removed'::text])))
);

--
-- Name: TABLE vendor_expense_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_expense_events IS 'Every write to a vendor''s expense book, in order. Append-only, enforced by a trigger; survives the deletion of the expense itself';

--
-- Name: vendor_expense_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.vendor_expense_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: vendor_expense_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.vendor_expense_events_id_seq OWNED BY public.vendor_expense_events.id;

--
-- Name: vendor_expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    category text NOT NULL,
    amount_paise integer NOT NULL,
    spent_on date NOT NULL,
    payee text,
    note text,
    payment_method text DEFAULT 'cash'::text NOT NULL,
    booking_id uuid,
    receipt_photo_id text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    recurring_id uuid,
    CONSTRAINT vendor_expenses_amount_paise_check CHECK (((amount_paise > 0) AND (amount_paise <= 100000000))),
    CONSTRAINT vendor_expenses_category_check CHECK ((category = ANY (ARRAY['staff'::text, 'delivery'::text, 'transport'::text, 'fuel'::text, 'rent'::text, 'utilities'::text, 'purchase'::text, 'repair'::text, 'maintenance'::text, 'marketing'::text, 'food'::text, 'packaging'::text, 'tax'::text, 'other'::text]))),
    CONSTRAINT vendor_expenses_note_check CHECK (((note IS NULL) OR (length(note) <= 300))),
    CONSTRAINT vendor_expenses_payee_check CHECK (((payee IS NULL) OR ((length(btrim(payee)) >= 1) AND (length(btrim(payee)) <= 120)))),
    CONSTRAINT vendor_expenses_payment_method_check CHECK ((payment_method = ANY (ARRAY['cash'::text, 'upi'::text, 'bank'::text, 'card'::text, 'other'::text]))),
    CONSTRAINT vendor_expenses_receipt_photo_id_check CHECK (((receipt_photo_id IS NULL) OR (length(receipt_photo_id) <= 255)))
);

--
-- Name: TABLE vendor_expenses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_expenses IS 'Money a vendor spent running their business, entered by them. The only part of their P&L that is not derivable from bookings, payouts, commission and damage';

--
-- Name: COLUMN vendor_expenses.spent_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_expenses.spent_on IS 'The day the money left, not the day the row was created; the P&L is keyed on this';

--
-- Name: COLUMN vendor_expenses.booking_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_expenses.booking_id IS 'Optional job costing. Null for a cost that belongs to no single booking, like rent';

--
-- Name: COLUMN vendor_expenses.receipt_photo_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_expenses.receipt_photo_id IS 'Cloudinary public_id inside this vendor''s own folder; private to them';

--
-- Name: COLUMN vendor_expenses.recurring_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_expenses.recurring_id IS 'The schedule this row was written from, if any. NULL for a cost the vendor typed in themselves.';

--
-- Name: vendor_recurring_expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_recurring_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    vendor_id uuid NOT NULL,
    category text NOT NULL,
    amount_paise integer NOT NULL,
    day_of_month integer NOT NULL,
    payee text,
    note text,
    payment_method text DEFAULT 'cash'::text NOT NULL,
    starts_on date NOT NULL,
    ends_on date,
    is_active boolean DEFAULT true NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vendor_recurring_expenses_amount_paise_check CHECK (((amount_paise > 0) AND (amount_paise <= 100000000))),
    CONSTRAINT vendor_recurring_expenses_category_check CHECK ((category = ANY (ARRAY['staff'::text, 'delivery'::text, 'transport'::text, 'fuel'::text, 'rent'::text, 'utilities'::text, 'purchase'::text, 'repair'::text, 'maintenance'::text, 'marketing'::text, 'food'::text, 'packaging'::text, 'tax'::text, 'other'::text]))),
    CONSTRAINT vendor_recurring_expenses_day_of_month_check CHECK (((day_of_month >= 1) AND (day_of_month <= 31))),
    CONSTRAINT vendor_recurring_expenses_note_check CHECK (((note IS NULL) OR (length(note) <= 300))),
    CONSTRAINT vendor_recurring_expenses_payee_check CHECK (((payee IS NULL) OR ((length(btrim(payee)) >= 1) AND (length(btrim(payee)) <= 120)))),
    CONSTRAINT vendor_recurring_expenses_payment_method_check CHECK ((payment_method = ANY (ARRAY['cash'::text, 'upi'::text, 'bank'::text, 'card'::text, 'other'::text]))),
    CONSTRAINT vendor_recurring_expenses_period CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))
);

--
-- Name: TABLE vendor_recurring_expenses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_recurring_expenses IS 'A cost that repeats monthly. The sweep writes an ordinary vendor_expenses row from it; nothing downstream can tell the two apart.';

--
-- Name: COLUMN vendor_recurring_expenses.day_of_month; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_recurring_expenses.day_of_month IS 'Clamped to the last day of a short month, so the 31st falls on the 28th in February rather than being skipped.';

--
-- Name: vendor_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendor_views (
    vendor_id uuid NOT NULL,
    viewed_on date NOT NULL,
    viewer_hash bytea NOT NULL,
    hits integer DEFAULT 1 NOT NULL,
    first_at timestamp with time zone DEFAULT now() NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vendor_views_hits_check CHECK ((hits > 0))
);

--
-- Name: TABLE vendor_views; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendor_views IS 'Profile views, one row per vendor/day/viewer: row count is people, sum(hits) is views. Swept after 400 days.';

--
-- Name: COLUMN vendor_views.viewer_hash; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_views.viewer_hash IS 'Keyed, day-salted hash of the signed-in user or the caller address and browser. Not reversible and not comparable across days.';

--
-- Name: COLUMN vendor_views.hits; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendor_views.hits IS 'How many times that viewer opened the profile that day.';

--
-- Name: vendors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vendors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    business_name text NOT NULL,
    category_id integer NOT NULL,
    city_id integer NOT NULL,
    area text,
    address text,
    lat numeric(9,6),
    lng numeric(9,6),
    about text,
    status public.vendor_status DEFAULT 'draft'::public.vendor_status NOT NULL,
    reject_reason text,
    razorpay_account_id text,
    rating_avg numeric(2,1) DEFAULT 0 NOT NULL,
    rating_count integer DEFAULT 0 NOT NULL,
    featured_until timestamp with time zone,
    approved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    service_radius_km integer,
    gstin text,
    info_requested_at timestamp with time zone,
    info_requested text,
    CONSTRAINT vendors_gstin_check CHECK ((gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'::text)),
    CONSTRAINT vendors_info_requested_check CHECK (((info_requested IS NULL) OR (length(info_requested) <= 500))),
    CONSTRAINT vendors_service_radius_km_check CHECK (((service_radius_km >= 1) AND (service_radius_km <= 500)))
);

--
-- Name: TABLE vendors; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.vendors IS 'A business profile owned by one user. status: draft → pending → approved / rejected / on_hold. featured_until puts it first in search.';

--
-- Name: COLUMN vendors.service_radius_km; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendors.service_radius_km IS 'Usual travel range from the vendor''s location; null = not set';

--
-- Name: COLUMN vendors.gstin; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendors.gstin IS 'The vendor''s GST number, if registered; customer invoices are tax invoices only with it';

--
-- Name: COLUMN vendors.info_requested; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.vendors.info_requested IS 'What a verifier asked the vendor to send or fix, when the profile was returned for more information rather than rejected';

--
-- Name: webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_events (
    id bigint NOT NULL,
    provider text DEFAULT 'razorpay'::text NOT NULL,
    event_id text NOT NULL,
    event text NOT NULL,
    payload jsonb NOT NULL,
    status text DEFAULT 'received'::text NOT NULL,
    result text,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    CONSTRAINT webhook_events_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT webhook_events_status_check CHECK ((status = ANY (ARRAY['received'::text, 'processed'::text, 'ignored'::text, 'failed'::text])))
);

--
-- Name: TABLE webhook_events; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.webhook_events IS 'Payment webhooks by provider event id: duplicates are answered without running twice; failures keep their error and are retried by the provider';

--
-- Name: COLUMN webhook_events.result; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.webhook_events.result IS 'What the event did, e.g. confirmed, refunded, already_done, amount_mismatch';

--
-- Name: webhook_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.webhook_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: webhook_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.webhook_events_id_seq OWNED BY public.webhook_events.id;

--
-- Name: admin_audit_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_audit_log ALTER COLUMN id SET DEFAULT nextval('public.admin_audit_log_id_seq'::regclass);

--
-- Name: booking_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_events ALTER COLUMN id SET DEFAULT nextval('public.booking_events_id_seq'::regclass);

--
-- Name: booking_state_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_state_history ALTER COLUMN id SET DEFAULT nextval('public.booking_state_history_id_seq'::regclass);

--
-- Name: categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories ALTER COLUMN id SET DEFAULT nextval('public.categories_id_seq'::regclass);

--
-- Name: cities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cities ALTER COLUMN id SET DEFAULT nextval('public.cities_id_seq'::regclass);

--
-- Name: coupon_redemptions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_redemptions ALTER COLUMN id SET DEFAULT nextval('public.coupon_redemptions_id_seq'::regclass);

--
-- Name: coupons id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons ALTER COLUMN id SET DEFAULT nextval('public.coupons_id_seq'::regclass);

--
-- Name: damage_report_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_report_events ALTER COLUMN id SET DEFAULT nextval('public.damage_report_events_id_seq'::regclass);

--
-- Name: dispute_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dispute_events ALTER COLUMN id SET DEFAULT nextval('public.dispute_events_id_seq'::regclass);

--
-- Name: featured_plans id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_plans ALTER COLUMN id SET DEFAULT nextval('public.featured_plans_id_seq'::regclass);

--
-- Name: inventory_movements id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements ALTER COLUMN id SET DEFAULT nextval('public.inventory_movements_id_seq'::regclass);

--
-- Name: messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages ALTER COLUMN id SET DEFAULT nextval('public.messages_id_seq'::regclass);

--
-- Name: notifications id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);

--
-- Name: risk_case_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_events ALTER COLUMN id SET DEFAULT nextval('public.risk_case_events_id_seq'::regclass);

--
-- Name: risk_signals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_signals ALTER COLUMN id SET DEFAULT nextval('public.risk_signals_id_seq'::regclass);

--
-- Name: service_config_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_config_history ALTER COLUMN id SET DEFAULT nextval('public.service_config_history_id_seq'::regclass);

--
-- Name: system_alerts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_alerts ALTER COLUMN id SET DEFAULT nextval('public.system_alerts_id_seq'::regclass);

--
-- Name: vendor_expense_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expense_events ALTER COLUMN id SET DEFAULT nextval('public.vendor_expense_events_id_seq'::regclass);

--
-- Name: webhook_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events ALTER COLUMN id SET DEFAULT nextval('public.webhook_events_id_seq'::regclass);

--
-- Name: admin_audit_log admin_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_audit_log
    ADD CONSTRAINT admin_audit_log_pkey PRIMARY KEY (id);

--
-- Name: admin_users admin_users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_users
    ADD CONSTRAINT admin_users_email_key UNIQUE (email);

--
-- Name: admin_users admin_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_users
    ADD CONSTRAINT admin_users_pkey PRIMARY KEY (id);

--
-- Name: availability availability_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.availability
    ADD CONSTRAINT availability_pkey PRIMARY KEY (vendor_id, day, slot);

--
-- Name: booking_addons booking_addons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_addons
    ADD CONSTRAINT booking_addons_pkey PRIMARY KEY (booking_id, addon_id);

--
-- Name: booking_changes booking_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_changes
    ADD CONSTRAINT booking_changes_pkey PRIMARY KEY (id);

--
-- Name: booking_charges booking_charges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_charges
    ADD CONSTRAINT booking_charges_pkey PRIMARY KEY (id);

--
-- Name: booking_events booking_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_events
    ADD CONSTRAINT booking_events_pkey PRIMARY KEY (id);

--
-- Name: booking_inspections booking_inspections_booking_id_phase_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_inspections
    ADD CONSTRAINT booking_inspections_booking_id_phase_key UNIQUE (booking_id, phase);

--
-- Name: booking_inspections booking_inspections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_inspections
    ADD CONSTRAINT booking_inspections_pkey PRIMARY KEY (id);

--
-- Name: booking_lines booking_lines_booking_id_inventory_item_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_lines
    ADD CONSTRAINT booking_lines_booking_id_inventory_item_id_key UNIQUE (booking_id, inventory_item_id);

--
-- Name: booking_lines booking_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_lines
    ADD CONSTRAINT booking_lines_pkey PRIMARY KEY (id);

--
-- Name: booking_state_history booking_state_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_state_history
    ADD CONSTRAINT booking_state_history_pkey PRIMARY KEY (id);

--
-- Name: booking_state_moves booking_state_moves_from_state_to_state_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_state_moves
    ADD CONSTRAINT booking_state_moves_from_state_to_state_key UNIQUE NULLS NOT DISTINCT (from_state, to_state);

--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);

--
-- Name: broadcast_recipients broadcast_recipients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcast_recipients
    ADD CONSTRAINT broadcast_recipients_pkey PRIMARY KEY (broadcast_id, user_id);

--
-- Name: broadcasts broadcasts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcasts
    ADD CONSTRAINT broadcasts_pkey PRIMARY KEY (id);

--
-- Name: capacity_holds capacity_holds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.capacity_holds
    ADD CONSTRAINT capacity_holds_pkey PRIMARY KEY (id);

--
-- Name: cash_receipts cash_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_receipts
    ADD CONSTRAINT cash_receipts_pkey PRIMARY KEY (id);

--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);

--
-- Name: categories categories_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_slug_key UNIQUE (slug);

--
-- Name: checkouts checkouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkouts
    ADD CONSTRAINT checkouts_pkey PRIMARY KEY (id);

--
-- Name: cities cities_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cities
    ADD CONSTRAINT cities_name_key UNIQUE (name);

--
-- Name: cities cities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cities
    ADD CONSTRAINT cities_pkey PRIMARY KEY (id);

--
-- Name: city_categories city_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.city_categories
    ADD CONSTRAINT city_categories_pkey PRIMARY KEY (city_id, category_id);

--
-- Name: commission_dues commission_dues_booking_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_dues
    ADD CONSTRAINT commission_dues_booking_id_key UNIQUE (booking_id);

--
-- Name: commission_dues commission_dues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_dues
    ADD CONSTRAINT commission_dues_pkey PRIMARY KEY (id);

--
-- Name: commission_rules commission_rules_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_rules
    ADD CONSTRAINT commission_rules_no_overlap EXCLUDE USING gist (scope_key WITH =, tstzrange(effective_from, effective_to) WITH &&);

--
-- Name: commission_rules commission_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_rules
    ADD CONSTRAINT commission_rules_pkey PRIMARY KEY (id);

--
-- Name: complaints complaints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_pkey PRIMARY KEY (id);

--
-- Name: conversations conversations_customer_id_vendor_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_customer_id_vendor_id_key UNIQUE (customer_id, vendor_id);

--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);

--
-- Name: coupon_cities coupon_cities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_cities
    ADD CONSTRAINT coupon_cities_pkey PRIMARY KEY (coupon_id, city_id);

--
-- Name: coupon_redemptions coupon_redemptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_redemptions
    ADD CONSTRAINT coupon_redemptions_pkey PRIMARY KEY (id);

--
-- Name: coupon_vendors coupon_vendors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_vendors
    ADD CONSTRAINT coupon_vendors_pkey PRIMARY KEY (coupon_id, vendor_id);

--
-- Name: coupons coupons_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_code_key UNIQUE (code);

--
-- Name: coupons coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_pkey PRIMARY KEY (id);

--
-- Name: customer_licences customer_licences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_licences
    ADD CONSTRAINT customer_licences_pkey PRIMARY KEY (user_id);

--
-- Name: damage_evidence damage_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_evidence
    ADD CONSTRAINT damage_evidence_pkey PRIMARY KEY (id);

--
-- Name: damage_report_events damage_report_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_report_events
    ADD CONSTRAINT damage_report_events_pkey PRIMARY KEY (id);

--
-- Name: damage_reports damage_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_pkey PRIMARY KEY (id);

--
-- Name: delivery_runs delivery_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_pkey PRIMARY KEY (id);

--
-- Name: device_tokens device_tokens_fcm_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_fcm_token_key UNIQUE (fcm_token);

--
-- Name: device_tokens device_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_pkey PRIMARY KEY (id);

--
-- Name: dispute_events dispute_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dispute_events
    ADD CONSTRAINT dispute_events_pkey PRIMARY KEY (id);

--
-- Name: dispute_evidence dispute_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dispute_evidence
    ADD CONSTRAINT dispute_evidence_pkey PRIMARY KEY (id);

--
-- Name: disputes disputes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_pkey PRIMARY KEY (id);

--
-- Name: event_budget_categories event_budget_categories_event_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_budget_categories
    ADD CONSTRAINT event_budget_categories_event_id_name_key UNIQUE (event_id, name);

--
-- Name: event_budget_categories event_budget_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_budget_categories
    ADD CONSTRAINT event_budget_categories_pkey PRIMARY KEY (id);

--
-- Name: event_expenses event_expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_expenses
    ADD CONSTRAINT event_expenses_pkey PRIMARY KEY (id);

--
-- Name: event_tasks event_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_tasks
    ADD CONSTRAINT event_tasks_pkey PRIMARY KEY (id);

--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);

--
-- Name: featured_plans featured_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_plans
    ADD CONSTRAINT featured_plans_pkey PRIMARY KEY (id);

--
-- Name: featured_purchases featured_purchases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_pkey PRIMARY KEY (id);

--
-- Name: featured_purchases featured_purchases_razorpay_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_razorpay_order_id_key UNIQUE (razorpay_order_id);

--
-- Name: featured_purchases featured_purchases_razorpay_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_razorpay_payment_id_key UNIQUE (razorpay_payment_id);

--
-- Name: handover_codes handover_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.handover_codes
    ADD CONSTRAINT handover_codes_pkey PRIMARY KEY (id);

--
-- Name: inspiration_categories inspiration_categories_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_categories
    ADD CONSTRAINT inspiration_categories_key_key UNIQUE (key);

--
-- Name: inspiration_categories inspiration_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_categories
    ADD CONSTRAINT inspiration_categories_pkey PRIMARY KEY (id);

--
-- Name: inspiration_items inspiration_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_items
    ADD CONSTRAINT inspiration_items_pkey PRIMARY KEY (id);

--
-- Name: inspiration_saves inspiration_saves_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_saves
    ADD CONSTRAINT inspiration_saves_pkey PRIMARY KEY (customer_id, item_id);

--
-- Name: inventory_items inventory_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_pkey PRIMARY KEY (id);

--
-- Name: inventory_movements inventory_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_pkey PRIMARY KEY (id);

--
-- Name: invoice_counters invoice_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_counters
    ADD CONSTRAINT invoice_counters_pkey PRIMARY KEY (series);

--
-- Name: invoices invoices_booking_id_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_booking_id_kind_key UNIQUE (booking_id, kind);

--
-- Name: invoices invoices_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_number_key UNIQUE (number);

--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);

--
-- Name: item_categories item_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_categories
    ADD CONSTRAINT item_categories_pkey PRIMARY KEY (id);

--
-- Name: media media_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);

--
-- Name: media media_public_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_public_id_key UNIQUE (public_id);

--
-- Name: media media_vendor_id_file_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_vendor_id_file_hash_key UNIQUE (vendor_id, file_hash);

--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);

--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

--
-- Name: otp_requests otp_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_requests
    ADD CONSTRAINT otp_requests_pkey PRIMARY KEY (id);

--
-- Name: packages packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_pkey PRIMARY KEY (id);

--
-- Name: payment_orders payment_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_orders
    ADD CONSTRAINT payment_orders_pkey PRIMARY KEY (id);

--
-- Name: payment_orders payment_orders_razorpay_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_orders
    ADD CONSTRAINT payment_orders_razorpay_order_id_key UNIQUE (razorpay_order_id);

--
-- Name: payment_orders payment_orders_razorpay_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_orders
    ADD CONSTRAINT payment_orders_razorpay_payment_id_key UNIQUE (razorpay_payment_id);

--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);

--
-- Name: payments payments_razorpay_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_razorpay_order_id_key UNIQUE (razorpay_order_id);

--
-- Name: payments payments_razorpay_refund_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_razorpay_refund_id_key UNIQUE (razorpay_refund_id);

--
-- Name: payouts payouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payouts
    ADD CONSTRAINT payouts_pkey PRIMARY KEY (id);

--
-- Name: payouts payouts_razorpay_transfer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payouts
    ADD CONSTRAINT payouts_razorpay_transfer_id_key UNIQUE (razorpay_transfer_id);

--
-- Name: platform_settings platform_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.platform_settings
    ADD CONSTRAINT platform_settings_pkey PRIMARY KEY (id);

--
-- Name: refund_requests refund_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_requests
    ADD CONSTRAINT refund_requests_pkey PRIMARY KEY (id);

--
-- Name: refunds refunds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_pkey PRIMARY KEY (id);

--
-- Name: refunds refunds_razorpay_refund_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_razorpay_refund_id_key UNIQUE (razorpay_refund_id);

--
-- Name: reservations reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reservations
    ADD CONSTRAINT reservations_pkey PRIMARY KEY (id);

--
-- Name: reservations reservations_resource_id_period_excl; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reservations
    ADD CONSTRAINT reservations_resource_id_period_excl EXCLUDE USING gist (resource_id WITH =, period WITH &&) WHERE ((status = ANY (ARRAY['hold'::text, 'active'::text])));

--
-- Name: resources resources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_pkey PRIMARY KEY (id);

--
-- Name: reviews reviews_booking_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_booking_id_key UNIQUE (booking_id);

--
-- Name: reviews reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_pkey PRIMARY KEY (id);

--
-- Name: risk_case_events risk_case_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_events
    ADD CONSTRAINT risk_case_events_pkey PRIMARY KEY (id);

--
-- Name: risk_case_signals risk_case_signals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_signals
    ADD CONSTRAINT risk_case_signals_pkey PRIMARY KEY (case_id, signal_id);

--
-- Name: risk_cases risk_cases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_cases
    ADD CONSTRAINT risk_cases_pkey PRIMARY KEY (id);

--
-- Name: risk_signals risk_signals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_signals
    ADD CONSTRAINT risk_signals_pkey PRIMARY KEY (id);

--
-- Name: service_addons service_addons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_addons
    ADD CONSTRAINT service_addons_pkey PRIMARY KEY (id);

--
-- Name: service_bundles service_bundles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_bundles
    ADD CONSTRAINT service_bundles_pkey PRIMARY KEY (id);

--
-- Name: service_config_history service_config_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_config_history
    ADD CONSTRAINT service_config_history_pkey PRIMARY KEY (id);

--
-- Name: service_config_history service_config_history_service_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_config_history
    ADD CONSTRAINT service_config_history_service_id_version_key UNIQUE (service_id, version);

--
-- Name: services services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_pkey PRIMARY KEY (id);

--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);

--
-- Name: sessions sessions_refresh_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_refresh_token_hash_key UNIQUE (refresh_token_hash);

--
-- Name: shortlists shortlists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortlists
    ADD CONSTRAINT shortlists_pkey PRIMARY KEY (customer_id, vendor_id);

--
-- Name: system_alerts system_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_alerts
    ADD CONSTRAINT system_alerts_pkey PRIMARY KEY (id);

--
-- Name: users users_phone_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_phone_key UNIQUE (phone);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: vendor_bank_accounts vendor_bank_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_bank_accounts
    ADD CONSTRAINT vendor_bank_accounts_pkey PRIMARY KEY (vendor_id);

--
-- Name: vendor_documents vendor_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_documents
    ADD CONSTRAINT vendor_documents_pkey PRIMARY KEY (id);

--
-- Name: vendor_expense_events vendor_expense_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expense_events
    ADD CONSTRAINT vendor_expense_events_pkey PRIMARY KEY (id);

--
-- Name: vendor_expenses vendor_expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expenses
    ADD CONSTRAINT vendor_expenses_pkey PRIMARY KEY (id);

--
-- Name: vendor_recurring_expenses vendor_recurring_expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_recurring_expenses
    ADD CONSTRAINT vendor_recurring_expenses_pkey PRIMARY KEY (id);

--
-- Name: vendor_views vendor_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_views
    ADD CONSTRAINT vendor_views_pkey PRIMARY KEY (vendor_id, viewed_on, viewer_hash);

--
-- Name: vendors vendors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendors
    ADD CONSTRAINT vendors_pkey PRIMARY KEY (id);

--
-- Name: vendors vendors_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendors
    ADD CONSTRAINT vendors_user_id_key UNIQUE (user_id);

--
-- Name: webhook_events webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (id);

--
-- Name: webhook_events webhook_events_provider_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_provider_event_id_key UNIQUE (provider, event_id);

--
-- Name: admin_audit_log_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_actor ON public.admin_audit_log USING btree (admin_id, id DESC);

--
-- Name: admin_audit_log_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_created_at_idx ON public.admin_audit_log USING btree (created_at DESC);

--
-- Name: admin_audit_log_request; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_request ON public.admin_audit_log USING btree (request_id) WHERE (request_id IS NOT NULL);

--
-- Name: admin_audit_log_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_target ON public.admin_audit_log USING btree (target_type, target_id, id DESC);

--
-- Name: admin_audit_log_target_type_target_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_audit_log_target_type_target_id_idx ON public.admin_audit_log USING btree (target_type, target_id);

--
-- Name: booking_changes_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_changes_booking_idx ON public.booking_changes USING btree (booking_id);

--
-- Name: booking_changes_one_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX booking_changes_one_open ON public.booking_changes USING btree (booking_id) WHERE (status = 'requested'::text);

--
-- Name: booking_charges_agreed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_charges_agreed_idx ON public.booking_charges USING btree (booking_id) WHERE (status = ANY (ARRAY['accepted'::text, 'resolved'::text]));

--
-- Name: booking_charges_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_charges_booking_idx ON public.booking_charges USING btree (booking_id);

--
-- Name: booking_charges_line_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_charges_line_idx ON public.booking_charges USING btree (booking_line_id) WHERE (booking_line_id IS NOT NULL);

--
-- Name: booking_events_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_events_booking_idx ON public.booking_events USING btree (booking_id, id);

--
-- Name: booking_state_history_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_state_history_booking_idx ON public.booking_state_history USING btree (booking_id, id);

--
-- Name: bookings_customer_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_customer_id_created_at_idx ON public.bookings USING btree (customer_id, created_at DESC);

--
-- Name: bookings_customer_requested_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_customer_requested_idx ON public.bookings USING btree (customer_id) WHERE (status = 'requested'::public.booking_status);

--
-- Name: bookings_day_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_day_status ON public.bookings USING btree (day, status);

--
-- Name: bookings_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_group_idx ON public.bookings USING btree (group_id) WHERE (group_id IS NOT NULL);

--
-- Name: bookings_idempotency_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bookings_idempotency_key ON public.bookings USING btree (customer_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);

--
-- Name: bookings_occupy_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_occupy_idx ON public.bookings USING btree (vendor_id, occupy_from, occupy_until) WHERE (status = ANY (ARRAY['requested'::public.booking_status, 'accepted'::public.booking_status, 'confirmed'::public.booking_status]));

--
-- Name: bookings_one_open_per_event_vendor; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bookings_one_open_per_event_vendor ON public.bookings USING btree (event_id, vendor_id) WHERE ((status = ANY (ARRAY['requested'::public.booking_status, 'accepted'::public.booking_status, 'confirmed'::public.booking_status])) AND (booking_type = 'slot'::text));

--
-- Name: bookings_overdue_return_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_overdue_return_idx ON public.bookings USING btree (return_due_at) WHERE ((booking_type = ANY (ARRAY['rental'::text, 'transport'::text])) AND (status = 'confirmed'::public.booking_status) AND (fulfilment <> 'closed'::text));

--
-- Name: bookings_package_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_package_id_idx ON public.bookings USING btree (package_id) WHERE (package_id IS NOT NULL);

--
-- Name: bookings_reminder_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_reminder_due_idx ON public.bookings USING btree (day) WHERE ((status = 'confirmed'::public.booking_status) AND (reminder_sent_at IS NULL));

--
-- Name: bookings_service_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_service_id_idx ON public.bookings USING btree (service_id) WHERE (service_id IS NOT NULL);

--
-- Name: bookings_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_state_idx ON public.bookings USING btree (state) WHERE (state = ANY (ARRAY['disputed'::public.booking_state, 'return_pending'::public.booking_state, 'in_progress'::public.booking_state]));

--
-- Name: bookings_status_day_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_status_day_idx ON public.bookings USING btree (status, day) WHERE (status = 'confirmed'::public.booking_status);

--
-- Name: bookings_status_pay_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_status_pay_by_idx ON public.bookings USING btree (status, pay_by) WHERE (status = 'accepted'::public.booking_status);

--
-- Name: bookings_status_respond_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_status_respond_by_idx ON public.bookings USING btree (status, respond_by) WHERE (status = 'requested'::public.booking_status);

--
-- Name: bookings_vendor_id_day_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_vendor_id_day_idx ON public.bookings USING btree (vendor_id, day);

--
-- Name: broadcasts_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX broadcasts_due ON public.broadcasts USING btree (scheduled_at) WHERE (status = 'scheduled'::text);

--
-- Name: broadcasts_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX broadcasts_queue ON public.broadcasts USING btree (status, created_at DESC);

--
-- Name: capacity_holds_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX capacity_holds_booking_idx ON public.capacity_holds USING btree (booking_id);

--
-- Name: capacity_holds_pool_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX capacity_holds_pool_idx ON public.capacity_holds USING gist (pool_key, period) WHERE (status = ANY (ARRAY['hold'::text, 'active'::text]));

--
-- Name: capacity_holds_pool_recent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX capacity_holds_pool_recent_idx ON public.capacity_holds USING btree (pool_key, created_at DESC);

--
-- Name: cash_receipts_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_receipts_booking_idx ON public.cash_receipts USING btree (booking_id, created_at);

--
-- Name: cash_receipts_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_receipts_created_idx ON public.cash_receipts USING btree (created_at DESC);

--
-- Name: categories_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX categories_parent ON public.categories USING btree (parent_id, sort_order) WHERE (parent_id IS NOT NULL);

--
-- Name: checkouts_idempotency_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX checkouts_idempotency_key ON public.checkouts USING btree (customer_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);

--
-- Name: commission_dues_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX commission_dues_open_idx ON public.commission_dues USING btree (vendor_id, created_at) WHERE (status = 'open'::text);

--
-- Name: commission_rules_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX commission_rules_lookup_idx ON public.commission_rules USING btree (scope_key, effective_from DESC);

--
-- Name: complaints_raised_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX complaints_raised_by_idx ON public.complaints USING btree (raised_by, created_at DESC);

--
-- Name: complaints_status_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX complaints_status_created_at_idx ON public.complaints USING btree (status, created_at);

--
-- Name: conversations_customer_id_last_message_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conversations_customer_id_last_message_at_idx ON public.conversations USING btree (customer_id, last_message_at DESC);

--
-- Name: conversations_vendor_id_last_message_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conversations_vendor_id_last_message_at_idx ON public.conversations USING btree (vendor_id, last_message_at DESC);

--
-- Name: coupon_redemptions_coupon_id_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX coupon_redemptions_coupon_id_status_idx ON public.coupon_redemptions USING btree (coupon_id, status);

--
-- Name: coupon_redemptions_customer_id_coupon_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX coupon_redemptions_customer_id_coupon_id_idx ON public.coupon_redemptions USING btree (customer_id, coupon_id);

--
-- Name: coupon_redemptions_one_live_per_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX coupon_redemptions_one_live_per_booking ON public.coupon_redemptions USING btree (booking_id) WHERE (status <> 'released'::text);

--
-- Name: damage_evidence_report_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_evidence_report_idx ON public.damage_evidence USING btree (report_id, created_at);

--
-- Name: damage_report_events_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_report_events_idx ON public.damage_report_events USING btree (report_id, id);

--
-- Name: damage_reports_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_booking_idx ON public.damage_reports USING btree (booking_id, created_at DESC);

--
-- Name: damage_reports_escalated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_escalated_idx ON public.damage_reports USING btree (created_at) WHERE (status = 'escalated'::text);

--
-- Name: damage_reports_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_item_idx ON public.damage_reports USING btree (inventory_item_id, created_at DESC) WHERE (inventory_item_id IS NOT NULL);

--
-- Name: damage_reports_line_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_line_idx ON public.damage_reports USING btree (booking_line_id);

--
-- Name: damage_reports_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_open_idx ON public.damage_reports USING btree (vendor_id, created_at DESC) WHERE (status <> ALL (ARRAY['resolved'::text, 'withdrawn'::text]));

--
-- Name: damage_reports_repair_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_repair_idx ON public.damage_reports USING btree (vendor_id, repair_status) WHERE (repair_status = ANY (ARRAY['requested'::text, 'in_progress'::text]));

--
-- Name: damage_reports_repaired_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX damage_reports_repaired_idx ON public.damage_reports USING btree (vendor_id, repaired_at) WHERE (repair_status = 'repaired'::text);

--
-- Name: delivery_runs_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_runs_booking_idx ON public.delivery_runs USING btree (booking_id, created_at DESC);

--
-- Name: delivery_runs_driver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_runs_driver_idx ON public.delivery_runs USING btree (driver_id, window_from) WHERE ((driver_id IS NOT NULL) AND (status <> ALL (ARRAY['delivered'::text, 'failed'::text, 'cancelled'::text])));

--
-- Name: delivery_runs_one_live; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX delivery_runs_one_live ON public.delivery_runs USING btree (booking_id, kind) WHERE (status <> ALL (ARRAY['failed'::text, 'cancelled'::text]));

--
-- Name: delivery_runs_ontime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_runs_ontime ON public.delivery_runs USING btree (vendor_id, completed_at) WHERE (status = 'delivered'::text);

--
-- Name: delivery_runs_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_runs_open_idx ON public.delivery_runs USING btree (vendor_id, window_from) WHERE (status <> ALL (ARRAY['delivered'::text, 'failed'::text, 'cancelled'::text]));

--
-- Name: delivery_runs_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_runs_vendor_idx ON public.delivery_runs USING btree (vendor_id, window_from DESC);

--
-- Name: device_tokens_user_id_app_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX device_tokens_user_id_app_idx ON public.device_tokens USING btree (user_id, app);

--
-- Name: dispute_events_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dispute_events_idx ON public.dispute_events USING btree (dispute_id, id);

--
-- Name: dispute_evidence_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dispute_evidence_idx ON public.dispute_evidence USING btree (dispute_id, created_at);

--
-- Name: disputes_assigned_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX disputes_assigned_idx ON public.disputes USING btree (assigned_to, created_at DESC) WHERE (assigned_to IS NOT NULL);

--
-- Name: disputes_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX disputes_booking_idx ON public.disputes USING btree (booking_id, created_at DESC);

--
-- Name: disputes_one_live_per_charge; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX disputes_one_live_per_charge ON public.disputes USING btree (charge_id) WHERE ((charge_id IS NOT NULL) AND (status <> ALL (ARRAY['resolved'::text, 'rejected'::text])));

--
-- Name: disputes_one_live_per_report; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX disputes_one_live_per_report ON public.disputes USING btree (damage_report_id) WHERE ((damage_report_id IS NOT NULL) AND (status <> ALL (ARRAY['resolved'::text, 'rejected'::text])));

--
-- Name: disputes_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX disputes_open_idx ON public.disputes USING btree (created_at) WHERE (status = ANY (ARRAY['open'::text, 'under_review'::text, 'escalated'::text]));

--
-- Name: event_expenses_by_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_expenses_by_category ON public.event_expenses USING btree (category_id) WHERE (category_id IS NOT NULL);

--
-- Name: event_expenses_by_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_expenses_by_event ON public.event_expenses USING btree (event_id, created_at DESC);

--
-- Name: event_expenses_one_per_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_expenses_one_per_booking ON public.event_expenses USING btree (booking_id) WHERE (booking_id IS NOT NULL);

--
-- Name: event_tasks_by_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_tasks_by_event ON public.event_tasks USING btree (event_id, due_on, sort_order);

--
-- Name: event_tasks_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_tasks_due ON public.event_tasks USING btree (due_on) WHERE (done_at IS NULL);

--
-- Name: events_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_customer_id_idx ON public.events USING btree (customer_id, event_date);

--
-- Name: featured_purchases_status_paid_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX featured_purchases_status_paid_at_idx ON public.featured_purchases USING btree (status, paid_at);

--
-- Name: featured_purchases_vendor_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX featured_purchases_vendor_id_created_at_idx ON public.featured_purchases USING btree (vendor_id, created_at DESC);

--
-- Name: featured_purchases_vendor_paid_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX featured_purchases_vendor_paid_idx ON public.featured_purchases USING btree (vendor_id, paid_at) WHERE (status = 'paid'::text);

--
-- Name: handover_codes_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX handover_codes_open_idx ON public.handover_codes USING btree (booking_id, phase) WHERE (used_at IS NULL);

--
-- Name: inspiration_items_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inspiration_items_published ON public.inspiration_items USING btree (category_id, created_at DESC) WHERE is_published;

--
-- Name: inspiration_items_search; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inspiration_items_search ON public.inspiration_items USING gin (to_tsvector('simple'::regconfig, ((title || ' '::text) || COALESCE(description, ''::text))));

--
-- Name: inspiration_items_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inspiration_items_tags ON public.inspiration_items USING gin (tags);

--
-- Name: inspiration_saves_by_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inspiration_saves_by_customer ON public.inspiration_saves USING btree (customer_id, created_at DESC);

--
-- Name: inventory_items_attention_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_items_attention_idx ON public.inventory_items USING btree (vendor_id) WHERE ((deleted_at IS NULL) AND ((damaged_qty > 0) OR (maintenance_qty > 0) OR (condition = 'needs_repair'::text)));

--
-- Name: inventory_items_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_items_category_idx ON public.inventory_items USING btree (vendor_id, category_id) WHERE is_active;

--
-- Name: inventory_items_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_items_vendor_idx ON public.inventory_items USING btree (vendor_id);

--
-- Name: inventory_items_vendor_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_items_vendor_name ON public.inventory_items USING btree (vendor_id, lower(name)) WHERE (deleted_at IS NULL);

--
-- Name: inventory_movements_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_item_idx ON public.inventory_movements USING btree (inventory_item_id, created_at DESC);

--
-- Name: item_categories_default_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_categories_default_key ON public.item_categories USING btree (key) WHERE (vendor_id IS NULL);

--
-- Name: item_categories_vendor_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_categories_vendor_name ON public.item_categories USING btree (vendor_id, lower(name_en)) WHERE ((vendor_id IS NOT NULL) AND is_active);

--
-- Name: media_inventory_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_inventory_item_idx ON public.media USING btree (inventory_item_id) WHERE (inventory_item_id IS NOT NULL);

--
-- Name: media_resource_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_resource_idx ON public.media USING btree (resource_id) WHERE (resource_id IS NOT NULL);

--
-- Name: media_status_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_status_created_at_idx ON public.media USING btree (status, created_at) WHERE (status = 'pending'::public.review_status);

--
-- Name: media_vendor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_vendor_id_idx ON public.media USING btree (vendor_id);

--
-- Name: media_vendor_id_sort_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_vendor_id_sort_order_idx ON public.media USING btree (vendor_id, sort_order) WHERE (status = 'approved'::public.review_status);

--
-- Name: messages_conversation_id_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX messages_conversation_id_id_idx ON public.messages USING btree (conversation_id, id DESC);

--
-- Name: messages_sender_recent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX messages_sender_recent_idx ON public.messages USING btree (sender_id, created_at DESC);

--
-- Name: notifications_unpushed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_unpushed_idx ON public.notifications USING btree (id) WHERE (pushed_at IS NULL);

--
-- Name: notifications_user_id_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_user_id_id_idx ON public.notifications USING btree (user_id, id DESC);

--
-- Name: otp_requests_ip_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX otp_requests_ip_created_at_idx ON public.otp_requests USING btree (ip, created_at DESC) WHERE (ip IS NOT NULL);

--
-- Name: otp_requests_phone_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX otp_requests_phone_created_at_idx ON public.otp_requests USING btree (phone, created_at DESC);

--
-- Name: otp_requests_sms_sent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX otp_requests_sms_sent_idx ON public.otp_requests USING btree (created_at) WHERE sms_sent;

--
-- Name: packages_vendor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX packages_vendor_id_idx ON public.packages USING btree (vendor_id);

--
-- Name: payment_orders_checkout_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payment_orders_checkout_idx ON public.payment_orders USING btree (checkout_id);

--
-- Name: payment_orders_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payment_orders_open_idx ON public.payment_orders USING btree (created_at) WHERE (status = 'created'::text);

--
-- Name: payments_booking_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payments_booking_id_idx ON public.payments USING btree (booking_id);

--
-- Name: payments_group_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX payments_group_booking_idx ON public.payments USING btree (order_group_id, booking_id) WHERE (order_group_id IS NOT NULL);

--
-- Name: payments_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payments_open_idx ON public.payments USING btree (created_at) WHERE (status = 'created'::public.payment_status);

--
-- Name: payments_paid_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payments_paid_day ON public.payments USING btree (paid_at) WHERE (status = ANY (ARRAY['paid'::public.payment_status, 'refunded'::public.payment_status]));

--
-- Name: payments_razorpay_payment_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX payments_razorpay_payment_id_key ON public.payments USING btree (razorpay_payment_id) WHERE (order_group_id IS NULL);

--
-- Name: payouts_one_per_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX payouts_one_per_booking ON public.payouts USING btree (booking_id);

--
-- Name: payouts_status_release_after_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payouts_status_release_after_idx ON public.payouts USING btree (status, release_after);

--
-- Name: payouts_vendor_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payouts_vendor_created_idx ON public.payouts USING btree (vendor_id, created_at DESC);

--
-- Name: payouts_vendor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payouts_vendor_id_idx ON public.payouts USING btree (vendor_id, release_after DESC);

--
-- Name: refund_requests_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_requests_booking_idx ON public.refund_requests USING btree (booking_id, created_at DESC);

--
-- Name: refund_requests_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX refund_requests_idempotency ON public.refund_requests USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);

--
-- Name: refund_requests_one_live_per_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX refund_requests_one_live_per_booking ON public.refund_requests USING btree (booking_id) WHERE (status = ANY (ARRAY['pending'::text, 'approved'::text]));

--
-- Name: refund_requests_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_requests_pending_idx ON public.refund_requests USING btree (created_at) WHERE (status = ANY (ARRAY['pending'::text, 'approved'::text]));

--
-- Name: refunds_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_booking_idx ON public.refunds USING btree (booking_id);

--
-- Name: refunds_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_due_idx ON public.refunds USING btree (next_attempt_at) WHERE (status = ANY (ARRAY['pending'::public.refund_status, 'sending'::public.refund_status]));

--
-- Name: reservations_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reservations_booking_idx ON public.reservations USING btree (booking_id);

--
-- Name: reservations_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reservations_expiry_idx ON public.reservations USING btree (expires_at) WHERE (status = 'hold'::text);

--
-- Name: resources_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX resources_user_idx ON public.resources USING btree (user_id) WHERE (user_id IS NOT NULL);

--
-- Name: resources_vehicle_registration_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX resources_vehicle_registration_key ON public.resources USING btree (upper((attributes ->> 'registration'::text))) WHERE (kind = 'vehicle'::text);

--
-- Name: resources_vendor_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX resources_vendor_kind_idx ON public.resources USING btree (vendor_id, kind);

--
-- Name: resources_vendor_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX resources_vendor_user ON public.resources USING btree (vendor_id, user_id) WHERE (user_id IS NOT NULL);

--
-- Name: reviews_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviews_customer_id_idx ON public.reviews USING btree (customer_id);

--
-- Name: reviews_vendor_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviews_vendor_id_created_at_idx ON public.reviews USING btree (vendor_id, created_at DESC) WHERE (NOT is_hidden);

--
-- Name: reviews_vendor_visible; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviews_vendor_visible ON public.reviews USING btree (vendor_id, rating) WHERE (NOT is_hidden);

--
-- Name: risk_case_events_case; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_case_events_case ON public.risk_case_events USING btree (case_id, id);

--
-- Name: risk_case_signals_one_case; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX risk_case_signals_one_case ON public.risk_case_signals USING btree (signal_id);

--
-- Name: risk_cases_assigned; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_cases_assigned ON public.risk_cases USING btree (assigned_to) WHERE (closed_at IS NULL);

--
-- Name: risk_cases_one_live_per_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX risk_cases_one_live_per_subject ON public.risk_cases USING btree (subject_kind, subject_id) WHERE (closed_at IS NULL);

--
-- Name: risk_cases_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_cases_queue ON public.risk_cases USING btree (status, score DESC, opened_at);

--
-- Name: risk_signals_once; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX risk_signals_once ON public.risk_signals USING btree (subject_kind, subject_id, rule, window_from);

--
-- Name: risk_signals_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_signals_recent ON public.risk_signals USING btree (created_at DESC);

--
-- Name: risk_signals_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX risk_signals_subject ON public.risk_signals USING btree (subject_kind, subject_id, id DESC);

--
-- Name: service_addons_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX service_addons_vendor_idx ON public.service_addons USING btree (vendor_id);

--
-- Name: service_bundles_admin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX service_bundles_admin_idx ON public.service_bundles USING btree (event_type, sort_order) WHERE ((vendor_id IS NULL) AND is_active);

--
-- Name: service_bundles_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX service_bundles_vendor_idx ON public.service_bundles USING btree (vendor_id) WHERE is_active;

--
-- Name: services_event_types_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX services_event_types_idx ON public.services USING gin (event_types) WHERE is_active;

--
-- Name: services_vendor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX services_vendor_id_idx ON public.services USING btree (vendor_id);

--
-- Name: sessions_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_user_id_idx ON public.sessions USING btree (user_id);

--
-- Name: shortlists_vendor_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shortlists_vendor_id_idx ON public.shortlists USING btree (vendor_id);

--
-- Name: system_alerts_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX system_alerts_open_idx ON public.system_alerts USING btree (created_at DESC) WHERE (resolved_at IS NULL);

--
-- Name: vendor_documents_vendor_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_documents_vendor_id_created_at_idx ON public.vendor_documents USING btree (vendor_id, created_at DESC);

--
-- Name: vendor_expense_events_expense_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_expense_events_expense_idx ON public.vendor_expense_events USING btree (expense_id, id);

--
-- Name: vendor_expense_events_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_expense_events_vendor_idx ON public.vendor_expense_events USING btree (vendor_id, id DESC);

--
-- Name: vendor_expenses_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_expenses_booking_idx ON public.vendor_expenses USING btree (booking_id) WHERE (booking_id IS NOT NULL);

--
-- Name: vendor_expenses_recurring_month_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX vendor_expenses_recurring_month_idx ON public.vendor_expenses USING btree (recurring_id, date_trunc('month'::text, (spent_on)::timestamp without time zone)) WHERE (recurring_id IS NOT NULL);

--
-- Name: vendor_expenses_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_expenses_vendor_idx ON public.vendor_expenses USING btree (vendor_id, spent_on DESC, id);

--
-- Name: vendor_recurring_expenses_vendor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_recurring_expenses_vendor_idx ON public.vendor_recurring_expenses USING btree (vendor_id) WHERE is_active;

--
-- Name: vendor_views_by_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendor_views_by_day ON public.vendor_views USING btree (viewed_on);

--
-- Name: vendors_area_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendors_area_trgm_idx ON public.vendors USING gin (area public.gin_trgm_ops);

--
-- Name: vendors_business_name_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendors_business_name_trgm_idx ON public.vendors USING gin (business_name public.gin_trgm_ops);

--
-- Name: vendors_city_id_category_id_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vendors_city_id_category_id_status_idx ON public.vendors USING btree (city_id, category_id, status);

--
-- Name: webhook_events_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhook_events_open_idx ON public.webhook_events USING btree (received_at) WHERE (status = ANY (ARRAY['received'::text, 'failed'::text]));

--
-- Name: admin_audit_log admin_audit_log_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER admin_audit_log_append_only BEFORE DELETE OR UPDATE ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION public.admin_audit_append_only();

--
-- Name: booking_charges booking_charges_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_charges_state AFTER INSERT OR UPDATE OF status ON public.booking_charges FOR EACH ROW EXECUTE FUNCTION public.booking_charge_touch();

--
-- Name: bookings bookings_state_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bookings_state_guard BEFORE INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.booking_state_guard();

--
-- Name: bookings bookings_state_log; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bookings_state_log AFTER INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.booking_state_log();

--
-- Name: broadcast_recipients broadcast_recipients_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER broadcast_recipients_append_only BEFORE DELETE OR UPDATE ON public.broadcast_recipients FOR EACH ROW EXECUTE FUNCTION public.admin_audit_append_only();

--
-- Name: categories categories_one_level_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER categories_one_level_trigger BEFORE INSERT OR UPDATE OF parent_id ON public.categories FOR EACH ROW EXECUTE FUNCTION public.categories_one_level();

--
-- Name: damage_evidence damage_evidence_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER damage_evidence_append_only BEFORE DELETE OR UPDATE ON public.damage_evidence FOR EACH ROW EXECUTE FUNCTION public.damage_append_only();

--
-- Name: damage_report_events damage_report_events_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER damage_report_events_append_only BEFORE DELETE OR UPDATE ON public.damage_report_events FOR EACH ROW EXECUTE FUNCTION public.damage_append_only();

--
-- Name: dispute_events dispute_events_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER dispute_events_append_only BEFORE DELETE OR UPDATE ON public.dispute_events FOR EACH ROW EXECUTE FUNCTION public.admin_ops_append_only();

--
-- Name: dispute_evidence dispute_evidence_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER dispute_evidence_append_only BEFORE DELETE OR UPDATE ON public.dispute_evidence FOR EACH ROW EXECUTE FUNCTION public.admin_ops_append_only();

--
-- Name: risk_case_events risk_case_events_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER risk_case_events_append_only BEFORE DELETE OR UPDATE ON public.risk_case_events FOR EACH ROW EXECUTE FUNCTION public.admin_audit_append_only();

--
-- Name: vendor_expense_events vendor_expense_events_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER vendor_expense_events_append_only BEFORE DELETE OR UPDATE ON public.vendor_expense_events FOR EACH ROW EXECUTE FUNCTION public.vendor_finance_append_only();

--
-- Name: vendor_expenses vendor_expenses_booking_owner; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER vendor_expenses_booking_owner BEFORE INSERT OR UPDATE OF booking_id, vendor_id ON public.vendor_expenses FOR EACH ROW EXECUTE FUNCTION public.vendor_expenses_booking_owner();

--
-- Name: admin_audit_log admin_audit_log_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_audit_log
    ADD CONSTRAINT admin_audit_log_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES public.admin_users(id);

--
-- Name: availability availability_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.availability
    ADD CONSTRAINT availability_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: booking_addons booking_addons_addon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_addons
    ADD CONSTRAINT booking_addons_addon_id_fkey FOREIGN KEY (addon_id) REFERENCES public.service_addons(id);

--
-- Name: booking_addons booking_addons_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_addons
    ADD CONSTRAINT booking_addons_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_changes booking_changes_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_changes
    ADD CONSTRAINT booking_changes_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_changes booking_changes_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_changes
    ADD CONSTRAINT booking_changes_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.users(id);

--
-- Name: booking_charges booking_charges_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_charges
    ADD CONSTRAINT booking_charges_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_charges booking_charges_booking_line_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_charges
    ADD CONSTRAINT booking_charges_booking_line_id_fkey FOREIGN KEY (booking_line_id) REFERENCES public.booking_lines(id) ON DELETE SET NULL;

--
-- Name: booking_charges booking_charges_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_charges
    ADD CONSTRAINT booking_charges_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);

--
-- Name: booking_events booking_events_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_events
    ADD CONSTRAINT booking_events_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_inspections booking_inspections_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_inspections
    ADD CONSTRAINT booking_inspections_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_inspections booking_inspections_recorded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_inspections
    ADD CONSTRAINT booking_inspections_recorded_by_fkey FOREIGN KEY (recorded_by) REFERENCES public.users(id);

--
-- Name: booking_lines booking_lines_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_lines
    ADD CONSTRAINT booking_lines_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: booking_lines booking_lines_inventory_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_lines
    ADD CONSTRAINT booking_lines_inventory_item_id_fkey FOREIGN KEY (inventory_item_id) REFERENCES public.inventory_items(id);

--
-- Name: booking_state_history booking_state_history_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_state_history
    ADD CONSTRAINT booking_state_history_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: bookings bookings_commission_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_commission_rule_id_fkey FOREIGN KEY (commission_rule_id) REFERENCES public.commission_rules(id);

--
-- Name: bookings bookings_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: bookings bookings_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id);

--
-- Name: bookings bookings_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.checkouts(id);

--
-- Name: bookings bookings_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.packages(id);

--
-- Name: bookings bookings_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_service_id_fkey FOREIGN KEY (service_id) REFERENCES public.services(id);

--
-- Name: bookings bookings_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: broadcast_recipients broadcast_recipients_broadcast_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcast_recipients
    ADD CONSTRAINT broadcast_recipients_broadcast_id_fkey FOREIGN KEY (broadcast_id) REFERENCES public.broadcasts(id) ON DELETE CASCADE;

--
-- Name: broadcast_recipients broadcast_recipients_notification_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcast_recipients
    ADD CONSTRAINT broadcast_recipients_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES public.notifications(id) ON DELETE SET NULL;

--
-- Name: broadcast_recipients broadcast_recipients_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcast_recipients
    ADD CONSTRAINT broadcast_recipients_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: broadcasts broadcasts_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.broadcasts
    ADD CONSTRAINT broadcasts_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.admin_users(id);

--
-- Name: capacity_holds capacity_holds_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.capacity_holds
    ADD CONSTRAINT capacity_holds_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: capacity_holds capacity_holds_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.capacity_holds
    ADD CONSTRAINT capacity_holds_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: cash_receipts cash_receipts_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_receipts
    ADD CONSTRAINT cash_receipts_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: cash_receipts cash_receipts_recorded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_receipts
    ADD CONSTRAINT cash_receipts_recorded_by_fkey FOREIGN KEY (recorded_by) REFERENCES public.users(id);

--
-- Name: categories categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE RESTRICT;

--
-- Name: checkouts checkouts_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkouts
    ADD CONSTRAINT checkouts_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: checkouts checkouts_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkouts
    ADD CONSTRAINT checkouts_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id);

--
-- Name: city_categories city_categories_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.city_categories
    ADD CONSTRAINT city_categories_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;

--
-- Name: city_categories city_categories_city_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.city_categories
    ADD CONSTRAINT city_categories_city_id_fkey FOREIGN KEY (city_id) REFERENCES public.cities(id) ON DELETE CASCADE;

--
-- Name: commission_dues commission_dues_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_dues
    ADD CONSTRAINT commission_dues_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: commission_dues commission_dues_settled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_dues
    ADD CONSTRAINT commission_dues_settled_by_fkey FOREIGN KEY (settled_by) REFERENCES public.admin_users(id);

--
-- Name: commission_dues commission_dues_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_dues
    ADD CONSTRAINT commission_dues_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: commission_rules commission_rules_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_rules
    ADD CONSTRAINT commission_rules_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE CASCADE;

--
-- Name: commission_rules commission_rules_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_rules
    ADD CONSTRAINT commission_rules_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.admin_users(id);

--
-- Name: commission_rules commission_rules_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commission_rules
    ADD CONSTRAINT commission_rules_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: complaints complaints_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: complaints complaints_raised_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_raised_by_fkey FOREIGN KEY (raised_by) REFERENCES public.users(id);

--
-- Name: conversations conversations_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: conversations conversations_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: coupon_cities coupon_cities_city_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_cities
    ADD CONSTRAINT coupon_cities_city_id_fkey FOREIGN KEY (city_id) REFERENCES public.cities(id) ON DELETE CASCADE;

--
-- Name: coupon_cities coupon_cities_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_cities
    ADD CONSTRAINT coupon_cities_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE CASCADE;

--
-- Name: coupon_redemptions coupon_redemptions_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_redemptions
    ADD CONSTRAINT coupon_redemptions_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: coupon_redemptions coupon_redemptions_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_redemptions
    ADD CONSTRAINT coupon_redemptions_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id);

--
-- Name: coupon_redemptions coupon_redemptions_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_redemptions
    ADD CONSTRAINT coupon_redemptions_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: coupon_vendors coupon_vendors_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_vendors
    ADD CONSTRAINT coupon_vendors_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.coupons(id) ON DELETE CASCADE;

--
-- Name: coupon_vendors coupon_vendors_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupon_vendors
    ADD CONSTRAINT coupon_vendors_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: coupons coupons_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id);

--
-- Name: customer_licences customer_licences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_licences
    ADD CONSTRAINT customer_licences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- Name: damage_evidence damage_evidence_report_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_evidence
    ADD CONSTRAINT damage_evidence_report_id_fkey FOREIGN KEY (report_id) REFERENCES public.damage_reports(id) ON DELETE CASCADE;

--
-- Name: damage_evidence damage_evidence_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_evidence
    ADD CONSTRAINT damage_evidence_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id);

--
-- Name: damage_report_events damage_report_events_report_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_report_events
    ADD CONSTRAINT damage_report_events_report_id_fkey FOREIGN KEY (report_id) REFERENCES public.damage_reports(id) ON DELETE CASCADE;

--
-- Name: damage_reports damage_reports_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: damage_reports damage_reports_booking_line_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_booking_line_id_fkey FOREIGN KEY (booking_line_id) REFERENCES public.booking_lines(id);

--
-- Name: damage_reports damage_reports_charge_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_charge_id_fkey FOREIGN KEY (charge_id) REFERENCES public.booking_charges(id) ON DELETE SET NULL;

--
-- Name: damage_reports damage_reports_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);

--
-- Name: damage_reports damage_reports_inventory_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_inventory_item_id_fkey FOREIGN KEY (inventory_item_id) REFERENCES public.inventory_items(id);

--
-- Name: damage_reports damage_reports_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.damage_reports
    ADD CONSTRAINT damage_reports_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: delivery_runs delivery_runs_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: delivery_runs delivery_runs_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);

--
-- Name: delivery_runs delivery_runs_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.resources(id);

--
-- Name: delivery_runs delivery_runs_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES public.resources(id);

--
-- Name: delivery_runs delivery_runs_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_runs
    ADD CONSTRAINT delivery_runs_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: device_tokens device_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- Name: dispute_events dispute_events_dispute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dispute_events
    ADD CONSTRAINT dispute_events_dispute_id_fkey FOREIGN KEY (dispute_id) REFERENCES public.disputes(id) ON DELETE CASCADE;

--
-- Name: dispute_evidence dispute_evidence_dispute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dispute_evidence
    ADD CONSTRAINT dispute_evidence_dispute_id_fkey FOREIGN KEY (dispute_id) REFERENCES public.disputes(id) ON DELETE CASCADE;

--
-- Name: disputes disputes_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.admin_users(id);

--
-- Name: disputes disputes_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: disputes disputes_charge_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_charge_id_fkey FOREIGN KEY (charge_id) REFERENCES public.booking_charges(id) ON DELETE SET NULL;

--
-- Name: disputes disputes_damage_report_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_damage_report_id_fkey FOREIGN KEY (damage_report_id) REFERENCES public.damage_reports(id) ON DELETE SET NULL;

--
-- Name: disputes disputes_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disputes
    ADD CONSTRAINT disputes_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.admin_users(id);

--
-- Name: event_budget_categories event_budget_categories_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_budget_categories
    ADD CONSTRAINT event_budget_categories_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;

--
-- Name: event_expenses event_expenses_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_expenses
    ADD CONSTRAINT event_expenses_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL;

--
-- Name: event_expenses event_expenses_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_expenses
    ADD CONSTRAINT event_expenses_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.event_budget_categories(id) ON DELETE SET NULL;

--
-- Name: event_expenses event_expenses_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_expenses
    ADD CONSTRAINT event_expenses_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;

--
-- Name: event_expenses event_expenses_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_expenses
    ADD CONSTRAINT event_expenses_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE SET NULL;

--
-- Name: event_tasks event_tasks_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_tasks
    ADD CONSTRAINT event_tasks_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;

--
-- Name: events events_city_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_city_id_fkey FOREIGN KEY (city_id) REFERENCES public.cities(id);

--
-- Name: events events_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: featured_purchases featured_purchases_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES public.admin_users(id);

--
-- Name: featured_purchases featured_purchases_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.featured_plans(id);

--
-- Name: featured_purchases featured_purchases_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.featured_purchases
    ADD CONSTRAINT featured_purchases_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: handover_codes handover_codes_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.handover_codes
    ADD CONSTRAINT handover_codes_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: inspiration_items inspiration_items_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_items
    ADD CONSTRAINT inspiration_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.inspiration_categories(id) ON DELETE RESTRICT;

--
-- Name: inspiration_items inspiration_items_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_items
    ADD CONSTRAINT inspiration_items_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.admin_users(id) ON DELETE SET NULL;

--
-- Name: inspiration_saves inspiration_saves_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_saves
    ADD CONSTRAINT inspiration_saves_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: inspiration_saves inspiration_saves_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspiration_saves
    ADD CONSTRAINT inspiration_saves_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.inspiration_items(id) ON DELETE CASCADE;

--
-- Name: inventory_items inventory_items_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.item_categories(id);

--
-- Name: inventory_items inventory_items_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_items
    ADD CONSTRAINT inventory_items_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: inventory_movements inventory_movements_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: inventory_movements inventory_movements_inventory_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_inventory_item_id_fkey FOREIGN KEY (inventory_item_id) REFERENCES public.inventory_items(id);

--
-- Name: invoices invoices_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: item_categories item_categories_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_categories
    ADD CONSTRAINT item_categories_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: media media_addon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_addon_id_fkey FOREIGN KEY (addon_id) REFERENCES public.service_addons(id);

--
-- Name: media media_inventory_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_inventory_item_id_fkey FOREIGN KEY (inventory_item_id) REFERENCES public.inventory_items(id);

--
-- Name: media media_resource_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_resource_id_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id);

--
-- Name: media media_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: messages messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id);

--
-- Name: messages messages_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.users(id);

--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- Name: packages packages_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: payment_orders payment_orders_checkout_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_orders
    ADD CONSTRAINT payment_orders_checkout_id_fkey FOREIGN KEY (checkout_id) REFERENCES public.checkouts(id);

--
-- Name: payment_orders payment_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_orders
    ADD CONSTRAINT payment_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: payments payments_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: payments payments_order_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_order_group_id_fkey FOREIGN KEY (order_group_id) REFERENCES public.payment_orders(id);

--
-- Name: payouts payouts_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payouts
    ADD CONSTRAINT payouts_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: payouts payouts_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payouts
    ADD CONSTRAINT payouts_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: refund_requests refund_requests_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_requests
    ADD CONSTRAINT refund_requests_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: refund_requests refund_requests_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_requests
    ADD CONSTRAINT refund_requests_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.admin_users(id);

--
-- Name: refund_requests refund_requests_dispute_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_requests
    ADD CONSTRAINT refund_requests_dispute_id_fkey FOREIGN KEY (dispute_id) REFERENCES public.disputes(id) ON DELETE SET NULL;

--
-- Name: refund_requests refund_requests_refund_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_requests
    ADD CONSTRAINT refund_requests_refund_id_fkey FOREIGN KEY (refund_id) REFERENCES public.refunds(id) ON DELETE SET NULL;

--
-- Name: refunds refunds_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: reservations reservations_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reservations
    ADD CONSTRAINT reservations_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: reservations reservations_resource_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reservations
    ADD CONSTRAINT reservations_resource_id_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id);

--
-- Name: resources resources_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- Name: resources resources_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.resources
    ADD CONSTRAINT resources_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: reviews reviews_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);

--
-- Name: reviews reviews_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: reviews reviews_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: risk_case_events risk_case_events_admin_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_events
    ADD CONSTRAINT risk_case_events_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES public.admin_users(id) ON DELETE SET NULL;

--
-- Name: risk_case_events risk_case_events_case_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_events
    ADD CONSTRAINT risk_case_events_case_id_fkey FOREIGN KEY (case_id) REFERENCES public.risk_cases(id) ON DELETE CASCADE;

--
-- Name: risk_case_signals risk_case_signals_case_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_signals
    ADD CONSTRAINT risk_case_signals_case_id_fkey FOREIGN KEY (case_id) REFERENCES public.risk_cases(id) ON DELETE CASCADE;

--
-- Name: risk_case_signals risk_case_signals_signal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_case_signals
    ADD CONSTRAINT risk_case_signals_signal_id_fkey FOREIGN KEY (signal_id) REFERENCES public.risk_signals(id) ON DELETE CASCADE;

--
-- Name: risk_cases risk_cases_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_cases
    ADD CONSTRAINT risk_cases_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.admin_users(id) ON DELETE SET NULL;

--
-- Name: risk_cases risk_cases_closed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.risk_cases
    ADD CONSTRAINT risk_cases_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES public.admin_users(id) ON DELETE SET NULL;

--
-- Name: service_addons service_addons_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_addons
    ADD CONSTRAINT service_addons_service_id_fkey FOREIGN KEY (service_id) REFERENCES public.services(id);

--
-- Name: service_addons service_addons_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_addons
    ADD CONSTRAINT service_addons_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: service_bundles service_bundles_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_bundles
    ADD CONSTRAINT service_bundles_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: service_config_history service_config_history_changed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_config_history
    ADD CONSTRAINT service_config_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES public.users(id);

--
-- Name: service_config_history service_config_history_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_config_history
    ADD CONSTRAINT service_config_history_service_id_fkey FOREIGN KEY (service_id) REFERENCES public.services(id);

--
-- Name: services services_resource_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_resource_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id);

--
-- Name: services services_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: sessions sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- Name: shortlists shortlists_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortlists
    ADD CONSTRAINT shortlists_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.users(id);

--
-- Name: shortlists shortlists_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shortlists
    ADD CONSTRAINT shortlists_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: system_alerts system_alerts_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_alerts
    ADD CONSTRAINT system_alerts_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.admin_users(id);

--
-- Name: users users_city_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_city_id_fkey FOREIGN KEY (city_id) REFERENCES public.cities(id);

--
-- Name: vendor_bank_accounts vendor_bank_accounts_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_bank_accounts
    ADD CONSTRAINT vendor_bank_accounts_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: vendor_bank_accounts vendor_bank_accounts_verified_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_bank_accounts
    ADD CONSTRAINT vendor_bank_accounts_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.admin_users(id);

--
-- Name: vendor_documents vendor_documents_resource_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_documents
    ADD CONSTRAINT vendor_documents_resource_id_fkey FOREIGN KEY (resource_id) REFERENCES public.resources(id);

--
-- Name: vendor_documents vendor_documents_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_documents
    ADD CONSTRAINT vendor_documents_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id);

--
-- Name: vendor_expense_events vendor_expense_events_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expense_events
    ADD CONSTRAINT vendor_expense_events_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: vendor_expenses vendor_expenses_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expenses
    ADD CONSTRAINT vendor_expenses_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL;

--
-- Name: vendor_expenses vendor_expenses_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expenses
    ADD CONSTRAINT vendor_expenses_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);

--
-- Name: vendor_expenses vendor_expenses_recurring_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expenses
    ADD CONSTRAINT vendor_expenses_recurring_id_fkey FOREIGN KEY (recurring_id) REFERENCES public.vendor_recurring_expenses(id) ON DELETE SET NULL;

--
-- Name: vendor_expenses vendor_expenses_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_expenses
    ADD CONSTRAINT vendor_expenses_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: vendor_recurring_expenses vendor_recurring_expenses_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_recurring_expenses
    ADD CONSTRAINT vendor_recurring_expenses_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);

--
-- Name: vendor_recurring_expenses vendor_recurring_expenses_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_recurring_expenses
    ADD CONSTRAINT vendor_recurring_expenses_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: vendor_views vendor_views_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendor_views
    ADD CONSTRAINT vendor_views_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.vendors(id) ON DELETE CASCADE;

--
-- Name: vendors vendors_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendors
    ADD CONSTRAINT vendors_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id);

--
-- Name: vendors vendors_city_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendors
    ADD CONSTRAINT vendors_city_id_fkey FOREIGN KEY (city_id) REFERENCES public.cities(id);

--
-- Name: vendors vendors_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vendors
    ADD CONSTRAINT vendors_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);

--
-- PostgreSQL database dump complete
--
