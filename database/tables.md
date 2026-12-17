<!-- GENERATED FILE: do not edit. Run `pnpm --filter @eventseva/backend db:docs` after adding a migration. -->

# EventSeva database tables

86 tables in PostgreSQL. Money is always in paise (₹1 = 100); `day` columns are India dates.
Table descriptions come from `COMMENT ON TABLE` in the migrations.

## Contents

- **Accounts and login:** [users](#users), [otp_requests](#otp_requests), [sessions](#sessions), [device_tokens](#device_tokens), [admin_users](#admin_users)
- **Catalogue:** [cities](#cities), [categories](#categories), [city_categories](#city_categories)
- **Vendors:** [vendors](#vendors), [vendor_documents](#vendor_documents), [vendor_bank_accounts](#vendor_bank_accounts), [services](#services), [packages](#packages), [media](#media), [availability](#availability), [vendor_views](#vendor_views)
- **Events and bookings:** [events](#events), [bookings](#bookings), [reviews](#reviews), [shortlists](#shortlists)
- **Booking engine: resources, holds and changes:** [resources](#resources), [reservations](#reservations), [capacity_holds](#capacity_holds), [service_addons](#service_addons), [booking_addons](#booking_addons), [booking_inspections](#booking_inspections), [booking_charges](#booking_charges), [booking_changes](#booking_changes), [booking_events](#booking_events), [customer_licences](#customer_licences)
- **Rental stock:** [item_categories](#item_categories), [inventory_items](#inventory_items), [booking_lines](#booking_lines), [inventory_movements](#inventory_movements)
- **Money:** [payments](#payments), [refunds](#refunds), [refund_requests](#refund_requests), [payouts](#payouts), [commission_rules](#commission_rules), [coupons](#coupons), [coupon_redemptions](#coupon_redemptions), [coupon_cities](#coupon_cities), [coupon_vendors](#coupon_vendors), [featured_plans](#featured_plans), [featured_purchases](#featured_purchases), [vendor_expenses](#vendor_expenses)
- **Messages, notifications and support:** [conversations](#conversations), [messages](#messages), [notifications](#notifications), [complaints](#complaints), [disputes](#disputes), [dispute_events](#dispute_events), [dispute_evidence](#dispute_evidence), [admin_audit_log](#admin_audit_log), [system_alerts](#system_alerts), [broadcasts](#broadcasts), [broadcast_recipients](#broadcast_recipients)
- **Risk and investigation:** [risk_signals](#risk_signals), [risk_cases](#risk_cases), [risk_case_signals](#risk_case_signals), [risk_case_events](#risk_case_events)
- **Other:** [booking_state_history](#booking_state_history), [booking_state_moves](#booking_state_moves), [cash_receipts](#cash_receipts), [checkouts](#checkouts), [commission_dues](#commission_dues), [damage_evidence](#damage_evidence), [damage_report_events](#damage_report_events), [damage_reports](#damage_reports), [delivery_runs](#delivery_runs), [event_budget_categories](#event_budget_categories), [event_expenses](#event_expenses), [event_tasks](#event_tasks), [handover_codes](#handover_codes), [inspiration_categories](#inspiration_categories), [inspiration_items](#inspiration_items), [inspiration_saves](#inspiration_saves), [invoice_counters](#invoice_counters), [invoices](#invoices), [payment_orders](#payment_orders), [platform_settings](#platform_settings), [service_bundles](#service_bundles), [service_config_history](#service_config_history), [vendor_expense_events](#vendor_expense_events), [vendor_recurring_expenses](#vendor_recurring_expenses), [webhook_events](#webhook_events)

## Allowed values (enums)

- `admin_role`: `super`, `support`, `verifier`, `finance`
- `booking_state`: `draft`, `pending_vendor`, `awaiting_payment`, `confirmed`, `in_progress`, `return_pending`, `completed`, `cancelled`, `expired`, `disputed`
- `booking_status`: `requested`, `accepted`, `rejected`, `expired`, `confirmed`, `completed`, `cancelled_by_customer`, `cancelled_by_vendor`
- `media_type`: `photo`, `video`
- `payment_status`: `created`, `paid`, `failed`, `refunded`
- `payment_type`: `advance`, `final`, `refund`, `deposit`
- `payout_status`: `scheduled`, `processing`, `paid`, `failed`, `held`
- `pricing_unit`: `per_event`, `per_day`, `per_shift`, `per_plate`, `per_hour`, `per_km`, `per_room_night`, `per_person`, `package`
- `refund_status`: `pending`, `sending`, `sent`, `failed`, `processed`
- `review_status`: `uploading`, `pending`, `approved`, `rejected`
- `slot_status`: `free`, `booked`, `blocked`
- `vendor_status`: `draft`, `pending`, `approved`, `rejected`, `on_hold`

## Accounts and login

### users

Everyone who logs in with a phone number: customers and vendors (a vendor is a user with a row in vendors). Deleted accounts keep the row with the phone replaced, for old bookings.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `phone` | text | yes |  |  |
| `name` | text |  |  |  |
| `city_id` | integer |  |  | → [cities](#cities).id |
| `language` | text | yes | `'en'::text` |  |
| `is_blocked` | boolean | yes | `false` |  |
| `deleted_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `announcements_opt_out` | boolean | yes | `false` | Switches off admin broadcasts. Transactional notifications (bookings, payments, handover) are unaffected. |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((language = ANY (ARRAY['en'::text, 'hi'::text])))`
- Unique: `UNIQUE (phone)`

</details>

### otp_requests

One row per OTP sent. Only an HMAC of the code is stored; attempts and created_at drive the 5-wrong-tries lock and the resend limits.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `phone` | text | yes |  |  |
| `code_hash` | text | yes |  |  |
| `attempts` | integer | yes | `0` |  |
| `ip` | inet |  |  |  |
| `expires_at` | timestamp with time zone | yes |  |  |
| `used_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `sms_sent` | boolean | yes | `true` | false when no SMS went out (Play Store reviewer number) |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON otp_requests USING btree (ip, created_at DESC) WHERE (ip IS NOT NULL)`
- Index: `CREATE INDEX ON otp_requests USING btree (phone, created_at DESC)`
- Index: `CREATE INDEX ON otp_requests USING btree (created_at) WHERE sms_sent`

</details>

### sessions

One row per logged-in device. Holds only a hash of the refresh token; revoked_at ends the session at once (logout, block, token reuse).

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `user_id` | uuid | yes |  | → [users](#users).id |
| `refresh_token_hash` | text | yes |  |  |
| `app` | text | yes |  |  |
| `device_name` | text |  |  |  |
| `expires_at` | timestamp with time zone | yes |  |  |
| `revoked_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))`
- Unique: `UNIQUE (refresh_token_hash)`
- Index: `CREATE INDEX ON sessions USING btree (user_id)`

</details>

### device_tokens

Firebase push tokens, per phone and app (customer or partner).

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `user_id` | uuid | yes |  | → [users](#users).id |
| `fcm_token` | text | yes |  |  |
| `platform` | text | yes |  |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `app` | text | yes | `'customer'::text` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))`
- Unique: `UNIQUE (fcm_token)`
- Index: `CREATE INDEX ON device_tokens USING btree (user_id, app)`

</details>

### admin_users

EventSeva team logins for the admin panel: email, scrypt password hash, 2FA secret, role, and lockout state.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `email` | text | yes |  |  |
| `password_hash` | text | yes |  |  |
| `totp_secret` | text | yes |  | 2FA secret, encrypted with BANK_DETAILS_KEY (v1:…); old plain rows are encrypted at the next login |
| `role` | admin_role | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `failed_logins` | integer | yes | `0` |  |
| `locked_until` | timestamp with time zone |  |  |  |
| `tokens_valid_after` | timestamp with time zone |  |  |  |
| `totp_last_step` | bigint |  |  | Time step of the last 2FA code accepted; older or equal steps are refused |
| `recovery_codes` | text[] | yes | `'{}'::text[]` | HMAC hashes of unused one-time recovery codes; a used code is removed |
| `step_up_until` | timestamp with time zone |  |  | Money and personal-data actions need no new 2FA code until this time (5 minutes after one) |
| `step_up_session` | bigint |  |  | The login (token issue time, ms) the window belongs to: another login never inherits it |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE (email)`

</details>

## Catalogue

### cities

Cities EventSeva works in (English and Hindi names). New cities start hidden.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | integer | yes | `nextval('cities_id_seq'::regclass)` | primary key |
| `name` | text | yes |  |  |
| `state` | text | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `name_hi` | text | yes |  |  |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE (name)`

</details>

### categories

Service types (DJ & Sound, Cook & Catering …), managed by super admins. Hidden instead of deleted.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | integer | yes | `nextval('categories_id_seq'::regclass)` | primary key |
| `slug` | text | yes |  |  |
| `name_en` | text | yes |  |  |
| `name_hi` | text | yes |  |  |
| `icon` | text | yes |  |  |
| `default_unit` | pricing_unit | yes |  |  |
| `sort_order` | integer | yes | `0` |  |
| `is_active` | boolean | yes | `true` |  |
| `booking_type` | text | yes | `'slot'::text` | How new services in this category are booked (slot, time_window, rental, per_person, staffing, appointment, transport, quote) |
| `group_key` | text | yes | `'other'::text` |  |
| `template` | jsonb | yes | `'{}'::jsonb` | Vendor attributes, customer questions and default rules for this kind of service; checked by checkTemplate() |
| `parent_id` | integer |  |  | → [categories](#categories).id |
| `image_url` | text |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((image_url IS NULL) OR (image_url ~ '^https://'::text)))`
- Check: `CHECK (((parent_id IS NULL) OR (parent_id <> id)))`
- Check: `CHECK ((booking_type = ANY (ARRAY['slot'::text, 'time_window'::text, 'rental'::text, 'per_person'::text, 'staffing'::text, 'appointment'::text, 'transport'::text, 'quote'::text])))`
- Check: `CHECK ((group_key = ANY (ARRAY['wedding'::text, 'entertainment'::text, 'catering'::text, 'transport'::text, 'wedding_services'::text, 'other'::text])))`
- Unique: `UNIQUE (slug)`
- Index: `CREATE INDEX ON categories USING btree (parent_id, sort_order) WHERE (parent_id IS NOT NULL)`

</details>

### city_categories

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `city_id` | integer | yes |  | primary key; → [cities](#cities).id |
| `category_id` | integer | yes |  | primary key; → [categories](#categories).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |

## Vendors

### vendors

A business profile owned by one user. status: draft → pending → approved / rejected / on_hold. featured_until puts it first in search.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `user_id` | uuid | yes |  | → [users](#users).id |
| `business_name` | text | yes |  |  |
| `category_id` | integer | yes |  | → [categories](#categories).id |
| `city_id` | integer | yes |  | → [cities](#cities).id |
| `area` | text |  |  |  |
| `address` | text |  |  |  |
| `lat` | numeric(9,6) |  |  |  |
| `lng` | numeric(9,6) |  |  |  |
| `about` | text |  |  |  |
| `status` | vendor_status | yes | `'draft'::vendor_status` |  |
| `reject_reason` | text |  |  |  |
| `razorpay_account_id` | text |  |  |  |
| `rating_avg` | numeric(2,1) | yes | `0` |  |
| `rating_count` | integer | yes | `0` |  |
| `featured_until` | timestamp with time zone |  |  |  |
| `approved_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `service_radius_km` | integer |  |  | Usual travel range from the vendor's location; null = not set |
| `gstin` | text |  |  | The vendor's GST number, if registered; customer invoices are tax invoices only with it |
| `info_requested_at` | timestamp with time zone |  |  |  |
| `info_requested` | text |  |  | What a verifier asked the vendor to send or fix, when the profile was returned for more information rather than rejected |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((info_requested IS NULL) OR (length(info_requested) <= 500)))`
- Check: `CHECK (((service_radius_km >= 1) AND (service_radius_km <= 500)))`
- Check: `CHECK ((gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'::text))`
- Unique: `UNIQUE (user_id)`
- Index: `CREATE INDEX ON vendors USING gin (area gin_trgm_ops)`
- Index: `CREATE INDEX ON vendors USING gin (business_name gin_trgm_ops)`
- Index: `CREATE INDEX ON vendors USING btree (city_id, category_id, status)`

</details>

### vendor_documents

Private ID documents (Aadhaar, PAN, GST, shop photo) for verification; only the last 4 Aadhaar digits are stored.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `doc_type` | text | yes |  |  |
| `storage_key` | text | yes |  |  |
| `last4` | text |  |  |  |
| `status` | review_status | yes | `'pending'::review_status` |  |
| `reviewed_by` | uuid |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `format` | text | yes | `'jpg'::text` |  |
| `reject_reason` | text |  |  |  |
| `resource_id` | uuid |  |  | → [resources](#resources).id |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((last4 IS NULL) OR (last4 ~ '^\d{4}$'::text)))`
- Check: `CHECK ((doc_type = ANY (ARRAY['aadhaar'::text, 'pan'::text, 'gst'::text, 'shop_photo'::text, 'vehicle_rc'::text, 'vehicle_insurance'::text, 'vehicle_permit'::text, 'vehicle_puc'::text, 'driver_licence'::text, 'police_verification'::text])))`
- Index: `CREATE INDEX ON vendor_documents USING btree (vendor_id, created_at DESC)`

</details>

### vendor_bank_accounts

Where payouts go. The account number is AES-256-GCM encrypted (BANK_DETAILS_KEY); only the last 4 digits are readable.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `vendor_id` | uuid | yes |  | primary key; → [vendors](#vendors).id |
| `holder_name` | text | yes |  |  |
| `account_enc` | text | yes |  |  |
| `account_last4` | text | yes |  |  |
| `ifsc` | text | yes |  |  |
| `upi_id` | text |  |  |  |
| `status` | text | yes | `'pending'::text` |  |
| `reject_reason` | text |  |  |  |
| `verified_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((account_last4 ~ '^\d{4}$'::text))`
- Check: `CHECK ((ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'::text))`
- Check: `CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])))`

</details>

### services

What a vendor sells, priced per unit (per event, per plate, per day …). Soft-deleted with is_active.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `title` | text | yes |  |  |
| `description` | text |  |  |  |
| `price_paise` | integer | yes |  |  |
| `unit` | pricing_unit | yes |  |  |
| `min_guests` | integer |  |  |  |
| `max_guests` | integer |  |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `booking_type` | text | yes | `'slot'::text` | Copied from the category when the service is created; old services stay slot |
| `pricing` | jsonb | yes | `'{}'::jsonb` | Pricing model and rates for the engine (fixed, hourly, daily, per_unit, per_person, per_trip, quote) |
| `rules` | jsonb | yes | `'{}'::jsonb` | Vendor overrides of the category rule defaults (durations, buffers, quantities, advance, deposit, approval) |
| `attributes` | jsonb | yes | `'{}'::jsonb` |  |
| `resource_id` | uuid |  |  | → [resources](#resources).id; For a service that is one specific resource (a car, a hall): that resource |
| `cash_allowed` | boolean | yes | `false` | The vendor accepts cash for this service: customers may choose to pay the whole booking to the vendor |
| `questions` | jsonb | yes | `'[]'::jsonb` | The vendor's own questions for the customer, asked after the category's (same field format) |
| `event_types` | text[] | yes | `'{}'::text[]` | Event types the service is offered for; empty means every event |
| `plans` | jsonb | yes | `'[]'::jsonb` | Rate plans: ways to book the service, each with its own pricing (and rule overrides); empty means the service pricing |
| `config_version` | integer | yes | `1` | Goes up by one with every change to pricing, rules, questions, plans or event types |
| `admin_disabled_at` | timestamp with time zone |  |  | Set when an admin took the service off the app; the vendor cannot switch it back on |
| `admin_disabled_reason` | text |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((admin_disabled_reason IS NULL) OR ((length(admin_disabled_reason) >= 3) AND (length(admin_disabled_reason) <= 500))))`
- Check: `CHECK ((config_version >= 1))`
- Check: `CHECK ((jsonb_typeof(plans) = 'array'::text))`
- Check: `CHECK ((jsonb_typeof(questions) = 'array'::text))`
- Check: `CHECK ((price_paise > 0))`
- Index: `CREATE INDEX ON services USING gin (event_types) WHERE is_active`
- Index: `CREATE INDEX ON services USING btree (vendor_id)`

</details>

### packages

Fixed-price bundles a vendor offers ("Gold: DJ + lights + 5 hours").

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `title` | text | yes |  |  |
| `items` | jsonb | yes | `'[]'::jsonb` |  |
| `price_paise` | integer | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `cash_allowed` | boolean | yes | `false` | The vendor accepts cash for this package |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((price_paise > 0))`
- Index: `CREATE INDEX ON packages USING btree (vendor_id)`

</details>

### media

Vendor photos and videos on Cloudinary. Customers see them only after admin approval.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `type` | media_type | yes |  |  |
| `public_id` | text | yes |  |  |
| `width` | integer | yes |  |  |
| `height` | integer | yes |  |  |
| `bytes` | integer | yes |  |  |
| `duration_sec` | integer |  |  |  |
| `blurhash` | text |  |  |  |
| `file_hash` | text | yes |  |  |
| `is_cover` | boolean | yes | `false` |  |
| `cover_crop` | jsonb |  |  |  |
| `sort_order` | integer | yes | `0` |  |
| `status` | review_status | yes | `'uploading'::review_status` |  |
| `reject_reason` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `resource_id` | uuid |  |  | → [resources](#resources).id |
| `addon_id` | uuid |  |  | → [service_addons](#service_addons).id |
| `inventory_item_id` | uuid |  |  | → [inventory_items](#inventory_items).id; Photo of a rental item (not shown in the vendor gallery) |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE (public_id)`
- Unique: `UNIQUE (vendor_id, file_hash)`
- Index: `CREATE INDEX ON media USING btree (inventory_item_id) WHERE (inventory_item_id IS NOT NULL)`
- Index: `CREATE INDEX ON media USING btree (resource_id) WHERE (resource_id IS NOT NULL)`
- Index: `CREATE INDEX ON media USING btree (status, created_at) WHERE (status = 'pending'::review_status)`
- Index: `CREATE INDEX ON media USING btree (vendor_id)`
- Index: `CREATE INDEX ON media USING btree (vendor_id, sort_order) WHERE (status = 'approved'::review_status)`

</details>

### availability

Busy slots on a vendor's calendar: booked (held by an accepted booking) or blocked by the vendor. Free days have no row.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `vendor_id` | uuid | yes |  | primary key; → [vendors](#vendors).id |
| `day` | date | yes |  | primary key |
| `slot` | text | yes | `'full'::text` | primary key |
| `status` | slot_status | yes | `'free'::slot_status` |  |
| `booking_id` | uuid |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((slot = ANY (ARRAY['full'::text, 'day'::text, 'night'::text])))`

</details>

### vendor_views

Profile views, one row per vendor/day/viewer: row count is people, sum(hits) is views. Swept after 400 days.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `vendor_id` | uuid | yes |  | primary key; → [vendors](#vendors).id |
| `viewed_on` | date | yes |  | primary key |
| `viewer_hash` | bytea | yes |  | primary key; Keyed, day-salted hash of the signed-in user or the caller address and browser. Not reversible and not comparable across days. |
| `hits` | integer | yes | `1` | How many times that viewer opened the profile that day. |
| `first_at` | timestamp with time zone | yes | `now()` |  |
| `last_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((hits > 0))`
- Index: `CREATE INDEX ON vendor_views USING btree (viewed_on)`

</details>

## Events and bookings

### events

A customer's occasion (wedding, birthday …) that bookings belong to.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `title` | text | yes |  |  |
| `event_type` | text | yes |  |  |
| `event_date` | date | yes |  |  |
| `city_id` | integer | yes |  | → [cities](#cities).id |
| `venue_address` | text |  |  |  |
| `guest_count` | integer |  |  |  |
| `budget_paise` | integer |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `venue_lat` | numeric(9,6) |  |  | Venue pin (with venue_lng); from the address or the phone's location |
| `venue_lng` | numeric(9,6) |  |  |  |
| `venue_landmark` | text |  |  | Nearby landmark to help the vendor find the venue |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((venue_lat IS NULL) = (venue_lng IS NULL)))`
- Index: `CREATE INDEX ON events USING btree (customer_id, event_date)`

</details>

### bookings

One vendor booked for one event and slot. requested → accepted → confirmed (advance paid) → completed; money in paise, priced by the server.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `event_id` | uuid | yes |  | → [events](#events).id |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `service_id` | uuid |  |  | → [services](#services).id |
| `package_id` | uuid |  |  | → [packages](#packages).id |
| `day` | date | yes |  |  |
| `slot` | text | yes | `'full'::text` |  |
| `details` | jsonb | yes | `'{}'::jsonb` |  |
| `amount_paise` | integer | yes |  |  |
| `advance_paise` | integer | yes |  |  |
| `commission_paise` | integer | yes |  |  |
| `status` | booking_status | yes | `'requested'::booking_status` |  |
| `respond_by` | timestamp with time zone | yes |  |  |
| `cancel_reason` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `quantity` | integer | yes | `1` |  |
| `pay_by` | timestamp with time zone |  |  |  |
| `refund_paise` | integer | yes | `0` |  |
| `discount_paise` | integer | yes | `0` |  |
| `payout_deduction_paise` | integer | yes | `0` |  |
| `progress` | text |  |  | Event day: on_the_way (with eta_at) or reached, set by the vendor |
| `progress_at` | timestamp with time zone |  |  |  |
| `eta_at` | timestamp with time zone |  |  |  |
| `reminder_sent_at` | timestamp with time zone |  |  | When the day-before reminder went to both sides |
| `booking_type` | text | yes | `'slot'::text` |  |
| `starts_at` | timestamp with time zone |  |  | When the service starts (pickup, dispatch, appointment); ends_at when it ends or is due back |
| `ends_at` | timestamp with time zone |  |  |  |
| `occupy_from` | timestamp with time zone |  |  | Resources are held from occupy_from to occupy_until: the service time plus setup, dismantling, cleaning and turnaround buffers |
| `occupy_until` | timestamp with time zone |  |  |  |
| `return_due_at` | timestamp with time zone |  |  |  |
| `snapshot` | jsonb | yes | `'{}'::jsonb` | Immutable copy of what was agreed: rules, pricing, the itemised quote, answers, add-ons and attributes |
| `cancellation_policy` | jsonb |  |  | Refund tiers agreed at booking time; later policy changes never apply to this booking |
| `tax_paise` | integer | yes | `0` |  |
| `deposit_paise` | integer | yes | `0` | Refundable security deposit; kept apart from booking revenue |
| `charges_paise` | integer | yes | `0` | Accepted extra charges (overtime, extra km, damage …) on top of amount_paise |
| `fulfilment` | text | yes | `'scheduled'::text` | Progress after confirmation. Rentals: scheduled → preparing → dispatched → delivered → return_pending → closed (returned and verified). Others: scheduled → assigned → ready → in_progress → return_pending → closed |
| `actual_start_at` | timestamp with time zone |  |  |  |
| `actual_end_at` | timestamp with time zone |  |  |  |
| `idempotency_key` | text |  |  |  |
| `deposit_settled_at` | timestamp with time zone |  |  | When agreed charges were taken from the security deposit and the rest refunded; rentals complete only after this |
| `group_id` | uuid |  |  | → [checkouts](#checkouts).id; The checkout this booking was made in, with the others booked at the same time |
| `state` | booking_state | yes |  | Lifecycle state, set by the database from status, fulfilment and disputed charges; see booking_state_moves |
| `pay_mode` | text | yes | `'online'::text` | online: advance, balance and deposit through Razorpay. cash: everything is paid to the vendor in person; confirmed when the vendor accepts |
| `overdue_reminded_at` | timestamp with time zone |  |  | Last time both sides were reminded that the return is late; null until the first reminder |
| `commission_rule_id` | uuid |  |  | → [commission_rules](#commission_rules).id; The commission_rules row this booking's commission_paise was computed from. Written once, at creation; null for bookings made before Phase G |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((ends_at IS NULL) OR (ends_at > starts_at)))`
- Check: `CHECK (((service_id IS NOT NULL) OR (package_id IS NOT NULL)))`
- Check: `CHECK ((deposit_paise >= 0))`
- Check: `CHECK ((discount_paise >= 0))`
- Check: `CHECK ((fulfilment = ANY (ARRAY['scheduled'::text, 'preparing'::text, 'assigned'::text, 'ready'::text, 'dispatched'::text, 'delivered'::text, 'in_progress'::text, 'return_pending'::text, 'closed'::text])))`
- Check: `CHECK ((pay_mode = ANY (ARRAY['online'::text, 'cash'::text])))`
- Check: `CHECK ((payout_deduction_paise >= 0))`
- Check: `CHECK ((progress = ANY (ARRAY['on_the_way'::text, 'reached'::text])))`
- Check: `CHECK ((quantity > 0))`
- Check: `CHECK ((slot = ANY (ARRAY['full'::text, 'day'::text, 'night'::text])))`
- Check: `CHECK ((tax_paise >= 0))`
- Index: `CREATE INDEX ON bookings USING btree (customer_id, created_at DESC)`
- Index: `CREATE INDEX ON bookings USING btree (customer_id) WHERE (status = 'requested'::booking_status)`
- Index: `CREATE INDEX ON bookings USING btree (day, status)`
- Index: `CREATE INDEX ON bookings USING btree (group_id) WHERE (group_id IS NOT NULL)`
- Index: `CREATE UNIQUE INDEX ON bookings USING btree (customer_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)`
- Index: `CREATE INDEX ON bookings USING btree (vendor_id, occupy_from, occupy_until) WHERE (status = ANY (ARRAY['requested'::booking_status, 'accepted'::booking_status, 'confirmed'::booking_status]))`
- Index: `CREATE UNIQUE INDEX ON bookings USING btree (event_id, vendor_id) WHERE ((status = ANY (ARRAY['requested'::booking_status, 'accepted'::booking_status, 'confirmed'::booking_status])) AND (booking_type = 'slot'::text))`
- Index: `CREATE INDEX ON bookings USING btree (return_due_at) WHERE ((booking_type = ANY (ARRAY['rental'::text, 'transport'::text])) AND (status = 'confirmed'::booking_status) AND (fulfilment <> 'closed'::text))`
- Index: `CREATE INDEX ON bookings USING btree (package_id) WHERE (package_id IS NOT NULL)`
- Index: `CREATE INDEX ON bookings USING btree (day) WHERE ((status = 'confirmed'::booking_status) AND (reminder_sent_at IS NULL))`
- Index: `CREATE INDEX ON bookings USING btree (service_id) WHERE (service_id IS NOT NULL)`
- Index: `CREATE INDEX ON bookings USING btree (state) WHERE (state = ANY (ARRAY['disputed'::booking_state, 'return_pending'::booking_state, 'in_progress'::booking_state]))`
- Index: `CREATE INDEX ON bookings USING btree (status, day) WHERE (status = 'confirmed'::booking_status)`
- Index: `CREATE INDEX ON bookings USING btree (status, pay_by) WHERE (status = 'accepted'::booking_status)`
- Index: `CREATE INDEX ON bookings USING btree (status, respond_by) WHERE (status = 'requested'::booking_status)`
- Index: `CREATE INDEX ON bookings USING btree (vendor_id, day)`

</details>

### reviews

One rating and comment per completed booking, with an optional vendor reply. Hidden reviews do not count in the rating.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `rating` | smallint | yes |  |  |
| `comment` | text |  |  |  |
| `vendor_reply` | text |  |  |  |
| `is_hidden` | boolean | yes | `false` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((rating >= 1) AND (rating <= 5)))`
- Unique: `UNIQUE (booking_id)`
- Index: `CREATE INDEX ON reviews USING btree (customer_id)`
- Index: `CREATE INDEX ON reviews USING btree (vendor_id, created_at DESC) WHERE (NOT is_hidden)`
- Index: `CREATE INDEX ON reviews USING btree (vendor_id, rating) WHERE (NOT is_hidden)`

</details>

### shortlists

Vendors a customer saved (the heart button).

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `customer_id` | uuid | yes |  | primary key; → [users](#users).id |
| `vendor_id` | uuid | yes |  | primary key; → [vendors](#vendors).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON shortlists USING btree (vendor_id)`

</details>

## Booking engine: resources, holds and changes

### resources

Vehicles, drivers, staff, artists, halls and equipment sets that one booking at a time can use; attributes validated per kind in code

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `kind` | text | yes |  |  |
| `name` | text | yes |  |  |
| `attributes` | jsonb | yes | `'{}'::jsonb` |  |
| `status` | text | yes | `'active'::text` |  |
| `verification` | text | yes | `'not_required'::text` |  |
| `reject_reason` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `user_id` | uuid |  |  | → [users](#users).id; For a driver or staff member who logs in: the account they use. NULL means the vendor records this person's work on their behalf |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((kind = ANY (ARRAY['vehicle'::text, 'driver'::text, 'staff'::text, 'artist'::text, 'venue'::text, 'equipment'::text, 'crew'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['active'::text, 'maintenance'::text, 'inactive'::text])))`
- Check: `CHECK ((verification = ANY (ARRAY['not_required'::text, 'pending'::text, 'approved'::text, 'rejected'::text, 'suspended'::text])))`
- Index: `CREATE INDEX ON resources USING btree (user_id) WHERE (user_id IS NOT NULL)`
- Index: `CREATE UNIQUE INDEX ON resources USING btree (upper((attributes ->> 'registration'::text))) WHERE (kind = 'vehicle'::text)`
- Index: `CREATE INDEX ON resources USING btree (vendor_id, kind)`
- Index: `CREATE UNIQUE INDEX ON resources USING btree (vendor_id, user_id) WHERE (user_id IS NOT NULL)`

</details>

### reservations

Time a resource is taken: a hold (expires), active (booked or blocked by the vendor), then released

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `resource_id` | uuid | yes |  | → [resources](#resources).id |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id |
| `period` | tstzrange | yes |  |  |
| `status` | text | yes |  |  |
| `reason` | text |  |  |  |
| `expires_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((status <> 'hold'::text) OR (expires_at IS NOT NULL)))`
- Check: `CHECK ((NOT isempty(period)))`
- Check: `CHECK ((status = ANY (ARRAY['hold'::text, 'active'::text, 'released'::text, 'expired'::text])))`
- Index: `CREATE INDEX ON reservations USING btree (booking_id)`
- Index: `CREATE INDEX ON reservations USING btree (expires_at) WHERE (status = 'hold'::text)`

</details>

### capacity_holds

Quantities taken from a pool for a time (item:<id> stock, staff:<kind> head-count, guests:<service> per day); checked under an advisory lock

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `pool_key` | text | yes |  |  |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id |
| `qty` | integer | yes |  |  |
| `period` | tstzrange | yes |  |  |
| `status` | text | yes |  |  |
| `expires_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `until_returned` | boolean | yes | `false` | Stock dispatched and not yet checked back in: blocks the pool past the end of its period |
| `note` | text |  |  | A vendor's own block (no booking): why the stock is unavailable |
| `released_at` | timestamp with time zone |  |  | When this hold stopped blocking the pool. Backfilled to created_at for holds released before 2026-11-20, so an old row does not claim to be live |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((booking_id IS NOT NULL) OR (note IS NOT NULL)))`
- Check: `CHECK ((length(note) <= 200))`
- Check: `CHECK ((qty > 0))`
- Check: `CHECK ((status = ANY (ARRAY['hold'::text, 'active'::text, 'released'::text, 'expired'::text])))`
- Index: `CREATE INDEX ON capacity_holds USING btree (booking_id)`
- Index: `CREATE INDEX ON capacity_holds USING gist (pool_key, period) WHERE (status = ANY (ARRAY['hold'::text, 'active'::text]))`
- Index: `CREATE INDEX ON capacity_holds USING btree (pool_key, created_at DESC)`

</details>

### service_addons

Optional extras a vendor offers (car decoration packages, drone, album, makeup trial); custom ones need vendor approval

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `service_id` | uuid |  |  | → [services](#services).id |
| `name` | text | yes |  |  |
| `kind` | text | yes | `'extra'::text` |  |
| `inclusions` | text[] | yes | `'{}'::text[]` |  |
| `exclusions` | text[] | yes | `'{}'::text[]` |  |
| `price_paise` | integer | yes |  |  |
| `setup_minutes` | integer | yes | `0` |  |
| `requires_approval` | boolean | yes | `false` |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((price_paise >= 0))`
- Check: `CHECK ((setup_minutes >= 0))`
- Index: `CREATE INDEX ON service_addons USING btree (vendor_id)`

</details>

### booking_addons

Extras chosen with a booking, at the price agreed; ones needing approval are approved or declined when the vendor accepts

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `booking_id` | uuid | yes |  | primary key; → [bookings](#bookings).id |
| `addon_id` | uuid | yes |  | primary key; → [service_addons](#service_addons).id |
| `price_paise` | integer | yes |  |  |
| `request_note` | text |  |  |  |
| `status` | text | yes |  |  |
| `decided_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((status = ANY (ARRAY['included'::text, 'pending_approval'::text, 'approved'::text, 'declined'::text])))`

</details>

### booking_inspections

Condition at handover and return (odometer, fuel, damage, counts, photos) and the customer's agreement or dispute

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `phase` | text | yes |  |  |
| `readings` | jsonb | yes | `'{}'::jsonb` |  |
| `notes` | text |  |  |  |
| `photo_ids` | text[] | yes | `'{}'::text[]` |  |
| `recorded_by` | uuid | yes |  | → [users](#users).id |
| `recorded_at` | timestamp with time zone | yes | `now()` |  |
| `customer_ack` | text |  |  |  |
| `customer_note` | text |  |  |  |
| `acked_at` | timestamp with time zone |  |  |  |
| `confirmed_by` | text |  |  | code: the customer gave the vendor their handover code, so this record counts as agreed |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((confirmed_by = 'code'::text))`
- Check: `CHECK ((customer_ack = ANY (ARRAY['agreed'::text, 'disputed'::text])))`
- Check: `CHECK ((phase = ANY (ARRAY['handover'::text, 'return'::text, 'dispatch'::text, 'delivery'::text, 'pickup'::text])))`
- Unique: `UNIQUE (booking_id, phase)`

</details>

### booking_charges

Extra charges after the service (km, hours, late return, damage …): proposed by the vendor, accepted or disputed by the customer, decided by an admin in a dispute

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `description` | text | yes |  |  |
| `qty` | numeric | yes | `1` |  |
| `amount_paise` | integer | yes |  |  |
| `status` | text | yes | `'proposed'::text` |  |
| `from_deposit` | boolean | yes | `false` |  |
| `evidence_ids` | text[] | yes | `'{}'::text[]` |  |
| `created_by` | uuid | yes |  | → [users](#users).id |
| `decided_by` | uuid |  |  |  |
| `decision_note` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `decided_at` | timestamp with time zone |  |  |  |
| `booking_line_id` | uuid |  |  | → [booking_lines](#booking_lines).id; The booking line this charge is for. NULL on rows written before 2026-12-13, which no reconciliation counts. |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((amount_paise > 0))`
- Check: `CHECK ((kind = ANY (ARRAY['extra_km'::text, 'extra_hours'::text, 'late_return'::text, 'waiting'::text, 'toll'::text, 'parking'::text, 'fuel'::text, 'damage'::text, 'missing'::text, 'cleaning'::text, 'extension'::text, 'guest_change'::text, 'other'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['proposed'::text, 'accepted'::text, 'disputed'::text, 'waived'::text, 'resolved'::text])))`
- Index: `CREATE INDEX ON booking_charges USING btree (booking_id) WHERE (status = ANY (ARRAY['accepted'::text, 'resolved'::text]))`
- Index: `CREATE INDEX ON booking_charges USING btree (booking_id)`
- Index: `CREATE INDEX ON booking_charges USING btree (booking_line_id) WHERE (booking_line_id IS NOT NULL)`

</details>

### booking_changes

Requests to extend, reschedule or change the quantity of a booking; one open at a time

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `requested_by` | uuid | yes |  | → [users](#users).id |
| `new_starts_at` | timestamp with time zone |  |  |  |
| `new_ends_at` | timestamp with time zone |  |  |  |
| `new_qty` | integer |  |  |  |
| `price_diff_paise` | integer | yes | `0` |  |
| `status` | text | yes | `'requested'::text` |  |
| `reason` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `decided_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((kind = ANY (ARRAY['extension'::text, 'reschedule'::text, 'quantity'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['requested'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))`
- Index: `CREATE INDEX ON booking_changes USING btree (booking_id)`
- Index: `CREATE UNIQUE INDEX ON booking_changes USING btree (booking_id) WHERE (status = 'requested'::text)`

</details>

### booking_events

Audit trail of every state change on a booking (who, when, what)

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('booking_events_id_seq'::regclass)` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `event` | text | yes |  |  |
| `actor_id` | uuid |  |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON booking_events USING btree (booking_id, id)`

</details>

### customer_licences

Driving licence for self-drive cars: number encrypted (BANK_DETAILS_KEY), verified by an admin or by the vendor at handover

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `user_id` | uuid | yes |  | primary key; → [users](#users).id |
| `number_enc` | text | yes |  |  |
| `number_last4` | text | yes |  |  |
| `date_of_birth` | date | yes |  |  |
| `expires_on` | date | yes |  |  |
| `storage_key` | text |  |  |  |
| `status` | text | yes | `'pending'::text` |  |
| `reject_reason` | text |  |  |  |
| `verified_by` | uuid |  |  |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `storage_format` | text |  |  | File type of the private licence photo in storage_key (for the expiring view link) |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])))`
- Check: `CHECK ((storage_format = ANY (ARRAY['jpg'::text, 'jpeg'::text, 'png'::text, 'pdf'::text])))`

</details>

## Rental stock

### item_categories

Groups for rental items: the defaults (tent, furniture, cooking, dining, serving, equipment) and categories vendors add themselves

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid |  |  | → [vendors](#vendors).id |
| `key` | text |  |  |  |
| `name_en` | text | yes |  |  |
| `name_hi` | text | yes |  |  |
| `examples_en` | text |  |  |  |
| `examples_hi` | text |  |  |  |
| `sort_order` | integer | yes | `100` |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((length(name_en) >= 2) AND (length(name_en) <= 40)))`
- Check: `CHECK (((length(name_hi) >= 1) AND (length(name_hi) <= 40)))`
- Check: `CHECK (((vendor_id IS NULL) = (key IS NOT NULL)))`
- Index: `CREATE UNIQUE INDEX ON item_categories USING btree (key) WHERE (vendor_id IS NULL)`
- Index: `CREATE UNIQUE INDEX ON item_categories USING btree (vendor_id, lower(name_en)) WHERE ((vendor_id IS NOT NULL) AND is_active)`

</details>

### inventory_items

Rental stock (plates, chairs, speakers, coolers …): how many exist, how many are in repair, price, deposit and damage charge per unit

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `name` | text | yes |  |  |
| `unit` | text | yes | `'piece'::text` |  |
| `total_qty` | integer | yes |  |  |
| `rent_paise` | integer | yes | `0` |  |
| `rent_per` | text | yes | `'booking'::text` | How the rent is counted: per booking (a flat hire), per day, or per hour. Days and hours are both rounded up — a part day is a day, a part hour is an hour. |
| `deposit_paise` | integer | yes | `0` |  |
| `damage_paise` | integer | yes | `0` |  |
| `min_qty` | integer | yes | `1` |  |
| `attributes` | jsonb | yes | `'{}'::jsonb` |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `category_id` | uuid |  |  | → [item_categories](#item_categories).id |
| `description` | text |  |  |  |
| `quality` | text | yes | `'standard'::text` | basic / standard / premium, or custom with quality_label |
| `quality_label` | text |  |  |  |
| `condition` | text | yes | `'good'::text` | Listing condition; needs_repair stops new bookings |
| `missing_paise` | integer | yes | `0` | Charge per unit not returned (0: use damage_paise) |
| `max_qty` | integer |  |  |  |
| `min_days` | integer | yes | `1` |  |
| `max_days` | integer |  |  |  |
| `deleted_at` | timestamp with time zone |  |  | Removed by the vendor but kept because bookings or stock records point to it |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `damaged_qty` | integer | yes | `0` | Units broken and not bookable: waiting to be repaired or written off |
| `maintenance_qty` | integer | yes | `0` | Units out for cleaning or servicing and expected back; not bookable |
| `repair_qty` | integer | yes | `(damaged_qty + maintenance_qty)` | Units out of use (damaged + maintenance), never bookable. Generated: write to the two columns it sums |
| `min_hours` | integer |  |  | Shortest hire in hours, for rent_per = hour only. NULL means one hour. |
| `max_hours` | integer |  |  | Longest hire in hours, for rent_per = hour only. NULL means no ceiling beyond the booking rules. |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((damaged_qty + maintenance_qty) <= total_qty))`
- Check: `CHECK (((deleted_at IS NULL) OR (NOT is_active)))`
- Check: `CHECK (((length(unit) >= 1) AND (length(unit) <= 20)))`
- Check: `CHECK (((max_days IS NULL) OR ((max_days >= 1) AND (max_days <= 60))))`
- Check: `CHECK (((max_days IS NULL) OR (max_days >= min_days)))`
- Check: `CHECK (((max_hours IS NULL) OR ((max_hours >= 1) AND (max_hours <= 720))))`
- Check: `CHECK (((max_hours IS NULL) OR (min_hours IS NULL) OR (max_hours >= min_hours)))`
- Check: `CHECK (((max_qty IS NULL) OR (max_qty >= 1)))`
- Check: `CHECK (((min_days >= 1) AND (min_days <= 60)))`
- Check: `CHECK (((min_hours IS NULL) OR ((min_hours >= 1) AND (min_hours <= 720))))`
- Check: `CHECK (((rent_per = 'hour'::text) OR ((min_hours IS NULL) AND (max_hours IS NULL))))`
- Check: `CHECK ((condition = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text])))`
- Check: `CHECK ((damage_paise >= 0))`
- Check: `CHECK ((damaged_qty >= 0))`
- Check: `CHECK ((deposit_paise >= 0))`
- Check: `CHECK ((length(description) <= 1000))`
- Check: `CHECK ((length(quality_label) <= 30))`
- Check: `CHECK ((maintenance_qty >= 0))`
- Check: `CHECK ((min_qty >= 1))`
- Check: `CHECK ((missing_paise >= 0))`
- Check: `CHECK ((quality = ANY (ARRAY['basic'::text, 'standard'::text, 'premium'::text, 'custom'::text])))`
- Check: `CHECK ((rent_paise >= 0))`
- Check: `CHECK ((rent_per = ANY (ARRAY['booking'::text, 'day'::text, 'hour'::text])))`
- Check: `CHECK ((total_qty >= 0))`
- Index: `CREATE INDEX ON inventory_items USING btree (vendor_id) WHERE ((deleted_at IS NULL) AND ((damaged_qty > 0) OR (maintenance_qty > 0) OR (condition = 'needs_repair'::text)))`
- Index: `CREATE INDEX ON inventory_items USING btree (vendor_id, category_id) WHERE is_active`
- Index: `CREATE INDEX ON inventory_items USING btree (vendor_id)`
- Index: `CREATE UNIQUE INDEX ON inventory_items USING btree (vendor_id, lower(name)) WHERE (deleted_at IS NULL)`

</details>

### booking_lines

Items a rental booking takes from stock and their trip: loaded → dispatched → delivered → returned / damaged / missing, then verified

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `inventory_item_id` | uuid | yes |  | → [inventory_items](#inventory_items).id |
| `qty` | integer | yes |  |  |
| `unit_paise` | integer | yes |  |  |
| `deposit_paise` | integer | yes | `0` |  |
| `dispatched_qty` | integer | yes | `0` |  |
| `returned_qty` | integer | yes | `0` |  |
| `damaged_qty` | integer | yes | `0` |  |
| `missing_qty` | integer | yes | `0` |  |
| `item_snapshot` | jsonb | yes | `'{}'::jsonb` | Item name, unit, quality, condition and charges as booked; later listing edits never change it |
| `damage_paise` | integer | yes | `0` |  |
| `missing_paise` | integer | yes | `0` |  |
| `loaded_qty` | integer | yes | `0` |  |
| `delivered_qty` | integer | yes | `0` |  |
| `note` | text |  |  |  |
| `verified_at` | timestamp with time zone |  |  |  |
| `dispatch_condition` | text |  |  | The condition these units were in when they left the yard; the "before" a damage report is argued against |
| `dispatch_note` | text |  |  | Defects the item already had at dispatch, written down so they are not charged for later |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((((returned_qty + damaged_qty) + missing_qty) <= dispatched_qty))`
- Check: `CHECK (((dispatch_note IS NULL) OR (length(dispatch_note) <= 500)))`
- Check: `CHECK (((loaded_qty <= qty) AND (dispatched_qty <= loaded_qty) AND (delivered_qty <= dispatched_qty)))`
- Check: `CHECK ((damage_paise >= 0))`
- Check: `CHECK ((damaged_qty >= 0))`
- Check: `CHECK ((delivered_qty >= 0))`
- Check: `CHECK ((dispatch_condition = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text])))`
- Check: `CHECK ((dispatched_qty >= 0))`
- Check: `CHECK ((length(note) <= 500))`
- Check: `CHECK ((loaded_qty >= 0))`
- Check: `CHECK ((missing_paise >= 0))`
- Check: `CHECK ((missing_qty >= 0))`
- Check: `CHECK ((qty > 0))`
- Check: `CHECK ((returned_qty >= 0))`
- Unique: `UNIQUE (booking_id, inventory_item_id)`

</details>

### inventory_movements

Every physical change to rental stock — opening count, additions, removals, damage, repair, maintenance, service, write-off, dispatch and return — with the bucket it moved and that bucket either side. Reservations and releases are not duplicated here: capacity_holds already records them

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('inventory_movements_id_seq'::regclass)` | primary key |
| `inventory_item_id` | uuid | yes |  | → [inventory_items](#inventory_items).id |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `qty` | integer | yes |  |  |
| `note` | text |  |  | Why it moved, in the vendor's words; required for a manual adjustment |
| `actor_id` | uuid |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `bucket` | text |  |  | Which stock number moved: total, damaged or maintenance. NULL for dispatch/return, which move units without changing a bucket |
| `prev_qty` | integer |  |  | That bucket before the movement (NULL on rows written before 2026-11-20) |
| `new_qty` | integer |  |  | That bucket after the movement; always prev_qty ± qty |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((((prev_qty IS NULL) = (new_qty IS NULL)) AND ((prev_qty IS NULL) OR (bucket IS NOT NULL)) AND ((prev_qty IS NULL) OR (abs((new_qty - prev_qty)) = qty))))`
- Check: `CHECK ((bucket = ANY (ARRAY['total'::text, 'damaged'::text, 'maintenance'::text])))`
- Check: `CHECK ((kind = ANY (ARRAY['dispatch'::text, 'return'::text, 'damaged'::text, 'missing'::text, 'repaired'::text, 'written_off'::text, 'added'::text, 'removed'::text, 'initial'::text, 'maintenance'::text, 'serviced'::text, 'adjusted'::text])))`
- Check: `CHECK ((new_qty >= 0))`
- Check: `CHECK ((prev_qty >= 0))`
- Check: `CHECK ((qty > 0))`
- Index: `CREATE INDEX ON inventory_movements USING btree (inventory_item_id, created_at DESC)`

</details>

## Money

### payments

Razorpay orders and payments for booking advances, and refunds (type = refund).

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `type` | payment_type | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `razorpay_order_id` | text |  |  |  |
| `razorpay_payment_id` | text |  |  |  |
| `status` | payment_status | yes | `'created'::payment_status` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `paid_at` | timestamp with time zone |  |  |  |
| `razorpay_refund_id` | text |  |  |  |
| `checked_at` | timestamp with time zone |  |  | Last time the reconciliation job asked the provider about this unpaid order |
| `order_group_id` | uuid |  |  | → [payment_orders](#payment_orders).id; Set when this booking was paid as part of one order for its checkout; razorpay_payment_id is then shared |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((type = 'refund'::payment_type) = (razorpay_refund_id IS NOT NULL)))`
- Check: `CHECK (((type = 'refund'::payment_type) OR (razorpay_order_id IS NOT NULL) OR (order_group_id IS NOT NULL)))`
- Unique: `UNIQUE (razorpay_order_id)`
- Unique: `UNIQUE (razorpay_refund_id)`
- Index: `CREATE INDEX ON payments USING btree (booking_id)`
- Index: `CREATE UNIQUE INDEX ON payments USING btree (order_group_id, booking_id) WHERE (order_group_id IS NOT NULL)`
- Index: `CREATE INDEX ON payments USING btree (created_at) WHERE (status = 'created'::payment_status)`
- Index: `CREATE INDEX ON payments USING btree (paid_at) WHERE (status = ANY (ARRAY['paid'::payment_status, 'refunded'::payment_status]))`
- Index: `CREATE UNIQUE INDEX ON payments USING btree (razorpay_payment_id) WHERE (order_group_id IS NULL)`

</details>

### refunds

Refund queue: every refund is recorded here first and sent to Razorpay after the booking change commits, with safe retries.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `razorpay_payment_id` | text | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `reason` | text | yes |  | cancellation, late_payment, replaced_order or admin |
| `status` | refund_status | yes | `'pending'::refund_status` | pending → sending → sent; failed after too many attempts (raises a system alert) |
| `attempts` | integer | yes | `0` |  |
| `next_attempt_at` | timestamp with time zone | yes | `now()` |  |
| `last_error` | text |  |  |  |
| `razorpay_refund_id` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `sent_at` | timestamp with time zone |  |  |  |
| `processed_at` | timestamp with time zone |  |  | When Razorpay said the money reached the customer (refund.processed webhook) |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((amount_paise > 0))`
- Unique: `UNIQUE (razorpay_refund_id)`
- Index: `CREATE INDEX ON refunds USING btree (booking_id)`
- Index: `CREATE INDEX ON refunds USING btree (next_attempt_at) WHERE (status = ANY (ARRAY['pending'::refund_status, 'sending'::refund_status]))`

</details>

### refund_requests

A request for money back on a booking: who asked, why, how much, who decided, and the queued refund it produced. One live request per booking

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `dispute_id` | uuid |  |  | → [disputes](#disputes).id |
| `requested_by_role` | text | yes |  |  |
| `requested_by` | uuid |  |  |  |
| `reason` | text | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `from_vendor_payout` | boolean | yes | `false` |  |
| `status` | text | yes | `'pending'::text` |  |
| `decided_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `decided_at` | timestamp with time zone |  |  |  |
| `decision_note` | text |  |  |  |
| `refund_id` | uuid |  |  | → [refunds](#refunds).id |
| `processed_at` | timestamp with time zone |  |  |  |
| `last_error` | text |  |  |  |
| `idempotency_key` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((amount_paise > 0) AND (amount_paise <= 100000000)))`
- Check: `CHECK (((decided_at IS NULL) = (decided_by IS NULL)))`
- Check: `CHECK (((decision_note IS NULL) OR (length(decision_note) <= 500)))`
- Check: `CHECK (((idempotency_key IS NULL) OR ((length(idempotency_key) >= 8) AND (length(idempotency_key) <= 120))))`
- Check: `CHECK (((length(btrim(reason)) >= 3) AND (length(btrim(reason)) <= 500)))`
- Check: `CHECK (((status <> 'processed'::text) OR (refund_id IS NOT NULL)))`
- Check: `CHECK (((status = 'pending'::text) = (decided_at IS NULL)))`
- Check: `CHECK (((status = 'processed'::text) = (processed_at IS NOT NULL)))`
- Check: `CHECK ((requested_by_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'processed'::text, 'failed'::text])))`
- Index: `CREATE INDEX ON refund_requests USING btree (booking_id, created_at DESC)`
- Index: `CREATE UNIQUE INDEX ON refund_requests USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL)`
- Index: `CREATE UNIQUE INDEX ON refund_requests USING btree (booking_id) WHERE (status = ANY (ARRAY['pending'::text, 'approved'::text]))`
- Index: `CREATE INDEX ON refund_requests USING btree (created_at) WHERE (status = ANY (ARRAY['pending'::text, 'approved'::text]))`

</details>

### payouts

What EventSeva owes a vendor for a completed booking (advance − commission − deductions), and when it was paid.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `amount_paise` | integer | yes |  |  |
| `release_after` | timestamp with time zone | yes |  |  |
| `razorpay_transfer_id` | text |  |  |  |
| `status` | payout_status | yes | `'scheduled'::payout_status` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `dues_deducted_paise` | integer | yes | `0` | Commission owed on cash bookings taken off this payout |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((dues_deducted_paise >= 0))`
- Unique: `UNIQUE (razorpay_transfer_id)`
- Index: `CREATE UNIQUE INDEX ON payouts USING btree (booking_id)`
- Index: `CREATE INDEX ON payouts USING btree (status, release_after)`
- Index: `CREATE INDEX ON payouts USING btree (vendor_id, created_at DESC)`
- Index: `CREATE INDEX ON payouts USING btree (vendor_id, release_after DESC)`

</details>

### commission_rules

What EventSeva charges, by platform, category or vendor, over a period. Most specific wins; two rules for one target can never overlap in time

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `scope` | text | yes |  |  |
| `category_id` | integer |  |  | → [categories](#categories).id |
| `vendor_id` | uuid |  |  | → [vendors](#vendors).id |
| `kind` | text | yes |  |  |
| `percent` | numeric(5,2) |  |  |  |
| `fixed_paise` | integer |  |  |  |
| `effective_from` | timestamp with time zone | yes |  |  |
| `effective_to` | timestamp with time zone |  |  | Null means until further notice. A rule is never edited in place — it is closed and a new one starts |
| `note` | text |  |  |  |
| `created_by` | uuid | yes |  | → [admin_users](#admin_users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `scope_key` | text |  | `
CASE scope
    WHEN 'platform'::text THEN 'platform'::text
    WHEN 'category'::text THEN ('category:'::text \|\| category_id)
    ELSE ('vendor:'::text \|\| vendor_id)
END` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((((kind = 'percent'::text) AND (percent IS NOT NULL) AND (fixed_paise IS NULL)) OR ((kind = 'fixed'::text) AND (fixed_paise IS NOT NULL) AND (percent IS NULL))))`
- Check: `CHECK ((((scope = 'platform'::text) AND (category_id IS NULL) AND (vendor_id IS NULL)) OR ((scope = 'category'::text) AND (category_id IS NOT NULL) AND (vendor_id IS NULL)) OR ((scope = 'vendor'::text) AND (vendor_id IS NOT NULL) AND (category_id IS NULL))))`
- Check: `CHECK (((effective_to IS NULL) OR (effective_to > effective_from)))`
- Check: `CHECK (((fixed_paise >= 0) AND (fixed_paise <= 100000000)))`
- Check: `CHECK (((note IS NULL) OR (length(note) <= 300)))`
- Check: `CHECK (((percent >= (0)::numeric) AND (percent <= (100)::numeric)))`
- Check: `CHECK ((kind = ANY (ARRAY['percent'::text, 'fixed'::text])))`
- Check: `CHECK ((scope = ANY (ARRAY['platform'::text, 'category'::text, 'vendor'::text])))`
- Index: `CREATE INDEX ON commission_rules USING btree (scope_key, effective_from DESC)`

</details>

### coupons

Discount codes. EventSeva pays the discount; it lowers the advance paid online, never the vendor's payout.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | integer | yes | `nextval('coupons_id_seq'::regclass)` | primary key |
| `code` | text | yes |  |  |
| `title_en` | text | yes |  |  |
| `title_hi` | text | yes |  |  |
| `discount_type` | text | yes |  |  |
| `discount_value` | integer | yes |  |  |
| `max_discount_paise` | integer |  |  |  |
| `min_amount_paise` | integer | yes | `0` |  |
| `category_id` | integer |  |  | → [categories](#categories).id |
| `first_booking_only` | boolean | yes | `false` |  |
| `is_public` | boolean | yes | `true` |  |
| `max_uses` | integer |  |  |  |
| `per_customer_limit` | integer | yes | `1` |  |
| `valid_from` | timestamp with time zone | yes | `now()` |  |
| `valid_until` | timestamp with time zone |  |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((discount_type <> 'percent'::text) OR (discount_value <= 100)))`
- Check: `CHECK (((valid_until IS NULL) OR (valid_until > valid_from)))`
- Check: `CHECK ((code ~ '^[A-Z0-9]{3,20}$'::text))`
- Check: `CHECK ((discount_type = ANY (ARRAY['percent'::text, 'flat'::text])))`
- Check: `CHECK ((discount_value > 0))`
- Check: `CHECK ((max_discount_paise > 0))`
- Check: `CHECK ((max_uses > 0))`
- Check: `CHECK ((min_amount_paise >= 0))`
- Check: `CHECK ((per_customer_limit > 0))`
- Unique: `UNIQUE (code)`

</details>

### coupon_redemptions

A coupon on a booking: applied (held until payment), used (paid) or released (given back).

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('coupon_redemptions_id_seq'::regclass)` | primary key |
| `coupon_id` | integer | yes |  | → [coupons](#coupons).id |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `discount_paise` | integer | yes |  |  |
| `status` | text | yes | `'applied'::text` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `used_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((discount_paise > 0))`
- Check: `CHECK ((status = ANY (ARRAY['applied'::text, 'used'::text, 'released'::text])))`
- Index: `CREATE INDEX ON coupon_redemptions USING btree (coupon_id, status)`
- Index: `CREATE INDEX ON coupon_redemptions USING btree (customer_id, coupon_id)`
- Index: `CREATE UNIQUE INDEX ON coupon_redemptions USING btree (booking_id) WHERE (status <> 'released'::text)`

</details>

### coupon_cities

Cities a coupon is limited to. No rows at all means every city — an empty restriction list restricts nothing

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `coupon_id` | integer | yes |  | primary key; → [coupons](#coupons).id |
| `city_id` | integer | yes |  | primary key; → [cities](#cities).id |

### coupon_vendors

Vendors a coupon is limited to. No rows at all means every vendor

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `coupon_id` | integer | yes |  | primary key; → [coupons](#coupons).id |
| `vendor_id` | uuid | yes |  | primary key; → [vendors](#vendors).id |

### featured_plans

Paid featured-listing plans (days and price) that vendors can buy.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | integer | yes | `nextval('featured_plans_id_seq'::regclass)` | primary key |
| `name_en` | text | yes |  |  |
| `name_hi` | text | yes |  |  |
| `days` | integer | yes |  |  |
| `price_paise` | integer | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `sort_order` | integer | yes | `0` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((days >= 1) AND (days <= 365)))`
- Check: `CHECK ((price_paise >= 100))`

</details>

### featured_purchases

Each featured purchase or free grant, with its Razorpay payment and the period it covers.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `plan_id` | integer |  |  | → [featured_plans](#featured_plans).id |
| `days` | integer | yes |  |  |
| `amount_paise` | integer | yes | `0` |  |
| `razorpay_order_id` | text |  |  |  |
| `razorpay_payment_id` | text |  |  |  |
| `status` | text | yes | `'created'::text` |  |
| `granted_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `reason` | text |  |  |  |
| `starts_at` | timestamp with time zone |  |  |  |
| `ends_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `paid_at` | timestamp with time zone |  |  |  |
| `checked_at` | timestamp with time zone |  |  | Last time the reconciliation job asked the provider about this unpaid order |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((amount_paise >= 0))`
- Check: `CHECK ((days > 0))`
- Check: `CHECK ((status = ANY (ARRAY['created'::text, 'paid'::text, 'granted'::text])))`
- Unique: `UNIQUE (razorpay_order_id)`
- Unique: `UNIQUE (razorpay_payment_id)`
- Index: `CREATE INDEX ON featured_purchases USING btree (status, paid_at)`
- Index: `CREATE INDEX ON featured_purchases USING btree (vendor_id, created_at DESC)`
- Index: `CREATE INDEX ON featured_purchases USING btree (vendor_id, paid_at) WHERE (status = 'paid'::text)`

</details>

### vendor_expenses

Money a vendor spent running their business, entered by them. The only part of their P&L that is not derivable from bookings, payouts, commission and damage

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `category` | text | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `spent_on` | date | yes |  | The day the money left, not the day the row was created; the P&L is keyed on this |
| `payee` | text |  |  |  |
| `note` | text |  |  |  |
| `payment_method` | text | yes | `'cash'::text` |  |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id; Optional job costing. Null for a cost that belongs to no single booking, like rent |
| `receipt_photo_id` | text |  |  | Cloudinary public_id inside this vendor's own folder; private to them |
| `created_by` | uuid | yes |  | → [users](#users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `recurring_id` | uuid |  |  | → [vendor_recurring_expenses](#vendor_recurring_expenses).id; The schedule this row was written from, if any. NULL for a cost the vendor typed in themselves. |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((amount_paise > 0) AND (amount_paise <= 100000000)))`
- Check: `CHECK (((note IS NULL) OR (length(note) <= 300)))`
- Check: `CHECK (((payee IS NULL) OR ((length(btrim(payee)) >= 1) AND (length(btrim(payee)) <= 120))))`
- Check: `CHECK (((receipt_photo_id IS NULL) OR (length(receipt_photo_id) <= 255)))`
- Check: `CHECK ((category = ANY (ARRAY['staff'::text, 'delivery'::text, 'transport'::text, 'fuel'::text, 'rent'::text, 'utilities'::text, 'purchase'::text, 'repair'::text, 'maintenance'::text, 'marketing'::text, 'food'::text, 'packaging'::text, 'tax'::text, 'other'::text])))`
- Check: `CHECK ((payment_method = ANY (ARRAY['cash'::text, 'upi'::text, 'bank'::text, 'card'::text, 'other'::text])))`
- Index: `CREATE INDEX ON vendor_expenses USING btree (booking_id) WHERE (booking_id IS NOT NULL)`
- Index: `CREATE UNIQUE INDEX ON vendor_expenses USING btree (recurring_id, date_trunc('month'::text, (spent_on)::timestamp without time zone)) WHERE (recurring_id IS NOT NULL)`
- Index: `CREATE INDEX ON vendor_expenses USING btree (vendor_id, spent_on DESC, id)`

</details>

## Messages, notifications and support

### conversations

One chat thread per customer and vendor.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `last_message_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE (customer_id, vendor_id)`
- Index: `CREATE INDEX ON conversations USING btree (customer_id, last_message_at DESC)`
- Index: `CREATE INDEX ON conversations USING btree (vendor_id, last_message_at DESC)`

</details>

### messages

Chat messages. Phone numbers are masked in the API until a booking between the two is confirmed.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('messages_id_seq'::regclass)` | primary key |
| `conversation_id` | uuid | yes |  | → [conversations](#conversations).id |
| `sender_id` | uuid |  |  | → [users](#users).id |
| `body` | text | yes |  |  |
| `read_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `kind` | text | yes | `'text'::text` | text = typed by a person; booking = an automatic booking update (data has the details) |
| `data` | jsonb |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((kind = 'booking'::text) OR (sender_id IS NOT NULL)))`
- Check: `CHECK (((length(body) >= 1) AND (length(body) <= 2000)))`
- Check: `CHECK ((kind = ANY (ARRAY['text'::text, 'booking'::text])))`
- Index: `CREATE INDEX ON messages USING btree (conversation_id, id DESC)`
- Index: `CREATE INDEX ON messages USING btree (sender_id, created_at DESC)`

</details>

### notifications

In-app notifications in the user's language. pushed_at is set when the push to the phone has gone out.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('notifications_id_seq'::regclass)` | primary key |
| `user_id` | uuid | yes |  | → [users](#users).id |
| `kind` | text | yes |  |  |
| `title` | text | yes |  |  |
| `body` | text | yes |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `read_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `app` | text |  |  |  |
| `pushed_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((app = ANY (ARRAY['customer'::text, 'partner'::text])))`
- Index: `CREATE INDEX ON notifications USING btree (id) WHERE (pushed_at IS NULL)`
- Index: `CREATE INDEX ON notifications USING btree (user_id, id DESC)`

</details>

### complaints

Help & support requests from customers or vendors, optionally about a booking.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id |
| `raised_by` | uuid | yes |  | → [users](#users).id |
| `subject` | text | yes |  |  |
| `details` | text | yes |  |  |
| `status` | text | yes | `'open'::text` |  |
| `resolution` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'resolved'::text])))`
- Index: `CREATE INDEX ON complaints USING btree (raised_by, created_at DESC)`
- Index: `CREATE INDEX ON complaints USING btree (status, created_at)`

</details>

### disputes

A case file for an argument about one booking: what it is about, who raised it, who is looking at it, and how it ended. Points at the charge or damage report it concerns rather than copying the money

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `charge_id` | uuid |  |  | → [booking_charges](#booking_charges).id |
| `damage_report_id` | uuid |  |  | → [damage_reports](#damage_reports).id |
| `raised_by_role` | text | yes |  |  |
| `raised_by` | uuid |  |  |  |
| `subject` | text | yes |  |  |
| `details` | text | yes |  |  |
| `amount_paise` | integer |  |  |  |
| `status` | text | yes | `'open'::text` |  |
| `assigned_to` | uuid |  |  | → [admin_users](#admin_users).id |
| `decision` | text |  |  |  |
| `decision_note` | text |  |  |  |
| `resolved_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `resolved_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((amount_paise IS NULL) OR ((amount_paise > 0) AND (amount_paise <= 100000000))))`
- Check: `CHECK (((decision_note IS NULL) OR (length(decision_note) <= 4000)))`
- Check: `CHECK (((length(btrim(details)) >= 3) AND (length(btrim(details)) <= 4000)))`
- Check: `CHECK (((length(btrim(subject)) >= 3) AND (length(btrim(subject)) <= 200)))`
- Check: `CHECK (((resolved_at IS NULL) = (resolved_by IS NULL)))`
- Check: `CHECK (((status <> 'resolved'::text) OR (decision IS NOT NULL)))`
- Check: `CHECK (((status = ANY (ARRAY['resolved'::text, 'rejected'::text])) = (resolved_at IS NOT NULL)))`
- Check: `CHECK ((decision = ANY (ARRAY['customer'::text, 'vendor'::text, 'split'::text, 'no_fault'::text])))`
- Check: `CHECK ((kind = ANY (ARRAY['charge'::text, 'damage'::text, 'service'::text, 'payment'::text, 'other'::text])))`
- Check: `CHECK ((raised_by_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['open'::text, 'under_review'::text, 'resolved'::text, 'rejected'::text, 'escalated'::text])))`
- Index: `CREATE INDEX ON disputes USING btree (assigned_to, created_at DESC) WHERE (assigned_to IS NOT NULL)`
- Index: `CREATE INDEX ON disputes USING btree (booking_id, created_at DESC)`
- Index: `CREATE UNIQUE INDEX ON disputes USING btree (charge_id) WHERE ((charge_id IS NOT NULL) AND (status <> ALL (ARRAY['resolved'::text, 'rejected'::text])))`
- Index: `CREATE UNIQUE INDEX ON disputes USING btree (damage_report_id) WHERE ((damage_report_id IS NOT NULL) AND (status <> ALL (ARRAY['resolved'::text, 'rejected'::text])))`
- Index: `CREATE INDEX ON disputes USING btree (created_at) WHERE (status = ANY (ARRAY['open'::text, 'under_review'::text, 'escalated'::text]))`

</details>

### dispute_events

Everything that has happened to a dispute, in order. Append-only, enforced by a trigger; `internal` rows are admin working notes and are never shown to either party

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('dispute_events_id_seq'::regclass)` | primary key |
| `dispute_id` | uuid | yes |  | → [disputes](#disputes).id |
| `event` | text | yes |  |  |
| `actor_id` | uuid |  |  |  |
| `actor_role` | text | yes |  |  |
| `internal` | boolean | yes | `false` |  |
| `note` | text |  |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((note IS NULL) OR (length(note) <= 4000)))`
- Check: `CHECK ((actor_role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'system'::text])))`
- Check: `CHECK ((event = ANY (ARRAY['opened'::text, 'assigned'::text, 'status_changed'::text, 'note'::text, 'evidence_requested'::text, 'evidence_added'::text, 'decided'::text, 'escalated'::text, 'reopened'::text])))`
- Index: `CREATE INDEX ON dispute_events USING btree (dispute_id, id)`

</details>

### dispute_evidence

Photos and statements attached to a dispute. Append-only: evidence is added, never replaced or removed

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `dispute_id` | uuid | yes |  | → [disputes](#disputes).id |
| `role` | text | yes |  |  |
| `photo_id` | text |  |  |  |
| `note` | text |  |  |  |
| `uploaded_by` | uuid |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((note IS NULL) OR (length(note) <= 4000)))`
- Check: `CHECK (((photo_id IS NOT NULL) OR (note IS NOT NULL)))`
- Check: `CHECK (((photo_id IS NULL) OR (length(photo_id) <= 255)))`
- Check: `CHECK ((role = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text])))`
- Index: `CREATE INDEX ON dispute_evidence USING btree (dispute_id, created_at)`

</details>

### admin_audit_log

Every admin action (approve, refund, block, export …) with who, when, and the before/after values.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('admin_audit_log_id_seq'::regclass)` | primary key |
| `admin_id` | uuid | yes |  | → [admin_users](#admin_users).id |
| `action` | text | yes |  |  |
| `target_type` | text | yes |  |  |
| `target_id` | text | yes |  |  |
| `before` | jsonb |  |  |  |
| `after` | jsonb |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `request_id` | text |  | `NULLIF(current_setting('eventseva.request_id'::text, true), ''::text)` |  |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON admin_audit_log USING btree (admin_id, id DESC)`
- Index: `CREATE INDEX ON admin_audit_log USING btree (created_at DESC)`
- Index: `CREATE INDEX ON admin_audit_log USING btree (request_id) WHERE (request_id IS NOT NULL)`
- Index: `CREATE INDEX ON admin_audit_log USING btree (target_type, target_id, id DESC)`
- Index: `CREATE INDEX ON admin_audit_log USING btree (target_type, target_id)`

</details>

### system_alerts

Problems the system raises for the team (e.g. the daily SMS budget running out), shown on the admin dashboard until someone marks them resolved.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('system_alerts_id_seq'::regclass)` | primary key |
| `kind` | text | yes |  |  |
| `message` | text | yes |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `resolved_at` | timestamp with time zone |  |  |  |
| `resolved_by` | uuid |  |  | → [admin_users](#admin_users).id |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON system_alerts USING btree (created_at DESC) WHERE (resolved_at IS NULL)`

</details>

### broadcasts

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `title_en` | text | yes |  |  |
| `title_hi` | text | yes |  |  |
| `body_en` | text | yes |  |  |
| `body_hi` | text | yes |  |  |
| `audience` | text | yes |  |  |
| `city_ids` | integer[] | yes | `'{}'::integer[]` |  |
| `category_ids` | integer[] | yes | `'{}'::integer[]` |  |
| `status` | text | yes | `'draft'::text` |  |
| `scheduled_at` | timestamp with time zone |  |  |  |
| `recipients` | integer | yes | `0` |  |
| `sent_at` | timestamp with time zone |  |  |  |
| `created_by` | uuid | yes |  | → [admin_users](#admin_users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((length(btrim(body_en)) >= 3) AND (length(btrim(body_en)) <= 500)))`
- Check: `CHECK (((length(btrim(body_hi)) >= 3) AND (length(btrim(body_hi)) <= 500)))`
- Check: `CHECK (((length(btrim(title_en)) >= 3) AND (length(btrim(title_en)) <= 80)))`
- Check: `CHECK (((length(btrim(title_hi)) >= 3) AND (length(btrim(title_hi)) <= 80)))`
- Check: `CHECK (((status <> 'scheduled'::text) OR (scheduled_at IS NOT NULL)))`
- Check: `CHECK (((status = 'sent'::text) = (sent_at IS NOT NULL)))`
- Check: `CHECK ((audience = ANY (ARRAY['customers'::text, 'vendors'::text])))`
- Check: `CHECK ((recipients >= 0))`
- Check: `CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'sending'::text, 'sent'::text, 'cancelled'::text])))`
- Index: `CREATE INDEX ON broadcasts USING btree (scheduled_at) WHERE (status = 'scheduled'::text)`
- Index: `CREATE INDEX ON broadcasts USING btree (status, created_at DESC)`

</details>

### broadcast_recipients

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `broadcast_id` | uuid | yes |  | primary key; → [broadcasts](#broadcasts).id |
| `user_id` | uuid | yes |  | primary key; → [users](#users).id |
| `notification_id` | bigint |  |  | → [notifications](#notifications).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |

## Risk and investigation

### risk_signals

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('risk_signals_id_seq'::regclass)` | primary key |
| `subject_kind` | text | yes |  |  |
| `subject_id` | uuid | yes |  |  |
| `rule` | text | yes |  |  |
| `score` | integer | yes |  |  |
| `severity` | text | yes |  |  |
| `window_from` | timestamp with time zone | yes |  |  |
| `window_to` | timestamp with time zone | yes |  |  |
| `evidence` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((score > 0) AND (score <= 100)))`
- Check: `CHECK ((severity = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))`
- Check: `CHECK ((subject_kind = ANY (ARRAY['user'::text, 'vendor'::text])))`
- Check: `CHECK ((window_to > window_from))`
- Index: `CREATE UNIQUE INDEX ON risk_signals USING btree (subject_kind, subject_id, rule, window_from)`
- Index: `CREATE INDEX ON risk_signals USING btree (created_at DESC)`
- Index: `CREATE INDEX ON risk_signals USING btree (subject_kind, subject_id, id DESC)`

</details>

### risk_cases

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `subject_kind` | text | yes |  |  |
| `subject_id` | uuid | yes |  |  |
| `score` | integer | yes |  |  |
| `band` | text | yes |  |  |
| `status` | text | yes | `'open'::text` |  |
| `assigned_to` | uuid |  |  | → [admin_users](#admin_users).id |
| `opened_at` | timestamp with time zone | yes | `now()` |  |
| `closed_at` | timestamp with time zone |  |  |  |
| `closed_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `resolution` | text |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((((status = ANY (ARRAY['cleared'::text, 'action_taken'::text])) = (closed_at IS NOT NULL)) AND ((closed_at IS NULL) OR ((resolution IS NOT NULL) AND (length(btrim(resolution)) >= 3)))))`
- Check: `CHECK ((band = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text])))`
- Check: `CHECK ((score >= 0))`
- Check: `CHECK ((status = ANY (ARRAY['open'::text, 'investigating'::text, 'cleared'::text, 'action_taken'::text])))`
- Check: `CHECK ((subject_kind = ANY (ARRAY['user'::text, 'vendor'::text])))`
- Index: `CREATE INDEX ON risk_cases USING btree (assigned_to) WHERE (closed_at IS NULL)`
- Index: `CREATE UNIQUE INDEX ON risk_cases USING btree (subject_kind, subject_id) WHERE (closed_at IS NULL)`
- Index: `CREATE INDEX ON risk_cases USING btree (status, score DESC, opened_at)`

</details>

### risk_case_signals

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `case_id` | uuid | yes |  | primary key; → [risk_cases](#risk_cases).id |
| `signal_id` | bigint | yes |  | primary key; → [risk_signals](#risk_signals).id |

<details><summary>Rules and indexes</summary>

- Index: `CREATE UNIQUE INDEX ON risk_case_signals USING btree (signal_id)`

</details>

### risk_case_events

_No description yet._

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('risk_case_events_id_seq'::regclass)` | primary key |
| `case_id` | uuid | yes |  | → [risk_cases](#risk_cases).id |
| `admin_id` | uuid |  |  | → [admin_users](#admin_users).id |
| `event` | text | yes |  |  |
| `note` | text |  |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Index: `CREATE INDEX ON risk_case_events USING btree (case_id, id)`

</details>

## Other

### booking_state_history

Every booking state change: from, to, who (customer, vendor, admin, system job or payment gateway) and why

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('booking_state_history_id_seq'::regclass)` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `from_state` | booking_state |  |  |  |
| `to_state` | booking_state | yes |  |  |
| `status` | booking_status | yes |  |  |
| `fulfilment` | text | yes |  |  |
| `actor_kind` | text | yes |  |  |
| `actor_id` | uuid |  |  |  |
| `reason` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `request_id` | text |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((actor_kind = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'system'::text, 'gateway'::text])))`
- Index: `CREATE INDEX ON booking_state_history USING btree (booking_id, id)`

</details>

### booking_state_moves

The booking state machine: every allowed move (from_state NULL = a new booking)

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `from_state` | booking_state |  |  |  |
| `to_state` | booking_state | yes |  |  |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE NULLS NOT DISTINCT (from_state, to_state)`

</details>

### cash_receipts

Cash the vendor took from the customer (advance, balance, deposit) or gave back (deposit_return, refund), as the vendor recorded it; the customer is told each time

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `note` | text |  |  |  |
| `recorded_by` | uuid | yes |  | → [users](#users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((amount_paise > 0))`
- Check: `CHECK ((kind = ANY (ARRAY['advance'::text, 'balance'::text, 'deposit'::text, 'deposit_return'::text, 'refund'::text])))`
- Check: `CHECK ((length(note) <= 300))`
- Index: `CREATE INDEX ON cash_receipts USING btree (booking_id, created_at)`
- Index: `CREATE INDEX ON cash_receipts USING btree (created_at DESC)`

</details>

### checkouts

One customer action that booked several services (possibly several vendors) at once

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `event_id` | uuid | yes |  | → [events](#events).id |
| `idempotency_key` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Index: `CREATE UNIQUE INDEX ON checkouts USING btree (customer_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)`

</details>

### commission_dues

EventSeva commission on completed cash bookings, owed by the vendor: taken from their next online payouts, or settled / waived by finance

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `amount_paise` | integer | yes |  |  |
| `remaining_paise` | integer | yes |  |  |
| `status` | text | yes | `'open'::text` |  |
| `reference` | text |  |  | How it was settled: a payout id, a UPI/bank reference from finance, or the reason it was waived |
| `settled_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `settled_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((status <> 'settled'::text) OR (remaining_paise = 0)))`
- Check: `CHECK (((status = 'open'::text) = (settled_at IS NULL)))`
- Check: `CHECK ((amount_paise > 0))`
- Check: `CHECK ((length(reference) <= 200))`
- Check: `CHECK ((remaining_paise <= amount_paise))`
- Check: `CHECK ((remaining_paise >= 0))`
- Check: `CHECK ((status = ANY (ARRAY['open'::text, 'settled'::text, 'waived'::text])))`
- Unique: `UNIQUE (booking_id)`
- Index: `CREATE INDEX ON commission_dues USING btree (vendor_id, created_at) WHERE (status = 'open'::text)`

</details>

### damage_evidence

Photos and statements attached to a damage report. Append-only, enforced by a trigger: evidence is added, never replaced or removed

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `report_id` | uuid | yes |  | → [damage_reports](#damage_reports).id |
| `role` | text | yes |  |  |
| `photo_id` | text |  |  |  |
| `note` | text |  |  |  |
| `uploaded_by` | uuid | yes |  | → [users](#users).id |
| `uploaded_role` | text | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((note IS NULL) OR (length(note) <= 2000)))`
- Check: `CHECK (((photo_id IS NOT NULL) OR (note IS NOT NULL)))`
- Check: `CHECK (((photo_id IS NULL) OR (length(photo_id) <= 255)))`
- Check: `CHECK ((role = ANY (ARRAY['before'::text, 'after'::text, 'support'::text])))`
- Check: `CHECK ((uploaded_role = ANY (ARRAY['vendor'::text, 'customer'::text, 'admin'::text])))`
- Index: `CREATE INDEX ON damage_evidence USING btree (report_id, created_at)`

</details>

### damage_report_events

Everything that has happened to a damage report, in order. Append-only, enforced by a trigger

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('damage_report_events_id_seq'::regclass)` | primary key |
| `report_id` | uuid | yes |  | → [damage_reports](#damage_reports).id |
| `event` | text | yes |  |  |
| `actor_id` | uuid |  |  |  |
| `actor_role` | text | yes |  |  |
| `note` | text |  |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((note IS NULL) OR (length(note) <= 2000)))`
- Check: `CHECK ((actor_role = ANY (ARRAY['vendor'::text, 'customer'::text, 'admin'::text, 'system'::text])))`
- Check: `CHECK ((event = ANY (ARRAY['opened'::text, 'comment'::text, 'evidence_added'::text, 'status_changed'::text, 'cost_changed'::text, 'repair_changed'::text, 'responsibility_set'::text, 'escalated'::text, 'resolved'::text, 'withdrawn'::text])))`
- Index: `CREATE INDEX ON damage_report_events USING btree (report_id, id)`

</details>

### damage_reports

One damage incident or one missing-item investigation on one booking line: what happened, what it costs, whose fault (if anyone's), and how the argument about it ended

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `booking_line_id` | uuid | yes |  | → [booking_lines](#booking_lines).id |
| `inventory_item_id` | uuid |  |  | → [inventory_items](#inventory_items).id |
| `kind` | text | yes |  |  |
| `qty` | integer | yes |  |  |
| `category` | text | yes |  |  |
| `description` | text | yes |  |  |
| `condition_before` | text |  |  |  |
| `condition_after` | text |  |  |  |
| `estimated_cost_paise` | integer | yes | `0` |  |
| `actual_cost_paise` | integer |  |  |  |
| `expected_qty` | integer |  |  |  |
| `returned_qty` | integer |  |  |  |
| `responsible_party` | text | yes | `'undetermined'::text` | Starts undetermined and is only ever moved by a person. Liability is never assigned to the customer automatically |
| `resolution` | text |  |  |  |
| `repair_status` | text | yes | `'not_required'::text` |  |
| `repaired_at` | timestamp with time zone |  |  |  |
| `status` | text | yes | `'open'::text` |  |
| `charge_id` | uuid |  |  | → [booking_charges](#booking_charges).id; The booking_charges row this report produced, if any. A report with no charge is a vendor absorbing the cost, and is still on the item's record |
| `created_by` | uuid | yes |  | → [users](#users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `resolved_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((actual_cost_paise IS NULL) OR ((actual_cost_paise >= 0) AND (actual_cost_paise <= 100000000))))`
- Check: `CHECK (((estimated_cost_paise >= 0) AND (estimated_cost_paise <= 100000000)))`
- Check: `CHECK (((expected_qty IS NULL) OR (expected_qty >= 0)))`
- Check: `CHECK (((kind = 'missing'::text) = ((expected_qty IS NOT NULL) AND (returned_qty IS NOT NULL))))`
- Check: `CHECK (((length(btrim(description)) >= 3) AND (length(btrim(description)) <= 2000)))`
- Check: `CHECK (((qty >= 1) AND (qty <= 100000)))`
- Check: `CHECK (((repair_status = 'not_required'::text) OR (kind = 'damage'::text)))`
- Check: `CHECK (((repair_status = 'repaired'::text) = (repaired_at IS NOT NULL)))`
- Check: `CHECK (((resolution IS NULL) OR (length(resolution) <= 2000)))`
- Check: `CHECK (((returned_qty IS NULL) OR (returned_qty >= 0)))`
- Check: `CHECK (((status = 'resolved'::text) = (resolved_at IS NOT NULL)))`
- Check: `CHECK ((category = ANY (ARRAY['broken'::text, 'torn'::text, 'stained'::text, 'burnt'::text, 'scratched'::text, 'part_missing'::text, 'water_damage'::text, 'soiled'::text, 'lost'::text, 'not_returned'::text, 'other'::text])))`
- Check: `CHECK ((condition_after = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text])))`
- Check: `CHECK ((condition_before = ANY (ARRAY['new'::text, 'good'::text, 'used'::text, 'needs_repair'::text])))`
- Check: `CHECK ((kind = ANY (ARRAY['damage'::text, 'missing'::text])))`
- Check: `CHECK ((repair_status = ANY (ARRAY['not_required'::text, 'requested'::text, 'in_progress'::text, 'repaired'::text, 'written_off'::text])))`
- Check: `CHECK ((responsible_party = ANY (ARRAY['undetermined'::text, 'customer'::text, 'vendor'::text, 'driver'::text, 'shared'::text, 'no_fault'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['open'::text, 'under_review'::text, 'agreed'::text, 'disputed'::text, 'escalated'::text, 'resolved'::text, 'withdrawn'::text])))`
- Index: `CREATE INDEX ON damage_reports USING btree (booking_id, created_at DESC)`
- Index: `CREATE INDEX ON damage_reports USING btree (created_at) WHERE (status = 'escalated'::text)`
- Index: `CREATE INDEX ON damage_reports USING btree (inventory_item_id, created_at DESC) WHERE (inventory_item_id IS NOT NULL)`
- Index: `CREATE INDEX ON damage_reports USING btree (booking_line_id)`
- Index: `CREATE INDEX ON damage_reports USING btree (vendor_id, created_at DESC) WHERE (status <> ALL (ARRAY['resolved'::text, 'withdrawn'::text]))`
- Index: `CREATE INDEX ON damage_reports USING btree (vendor_id, repair_status) WHERE (repair_status = ANY (ARRAY['requested'::text, 'in_progress'::text]))`
- Index: `CREATE INDEX ON damage_reports USING btree (vendor_id, repaired_at) WHERE (repair_status = 'repaired'::text)`

</details>

### delivery_runs

One trip out to a venue or one trip back: the window, the address as given to the driver, who is driving, and how far the trip has got (scheduled → assigned → dispatched → out_for_delivery → delivered, or failed)

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id; The booking's vendor, copied so a vendor's schedule does not join every booking they have |
| `kind` | text | yes |  |  |
| `status` | text | yes | `'scheduled'::text` |  |
| `window_from` | timestamp with time zone | yes |  |  |
| `window_to` | timestamp with time zone | yes |  |  |
| `address` | text | yes |  | Copied from the event when the run is planned; editing the event afterwards must not move the lorry |
| `landmark` | text |  |  |  |
| `lat` | numeric(9,6) |  |  |  |
| `lng` | numeric(9,6) |  |  |  |
| `contact_name` | text |  |  |  |
| `contact_phone` | text |  |  | Who the driver rings at the gate. Shown to the assigned driver only, and only while the run is live |
| `instructions` | text |  |  |  |
| `driver_id` | uuid |  |  | → [resources](#resources).id |
| `vehicle_id` | uuid |  |  | → [resources](#resources).id |
| `staff_ids` | uuid[] | yes | `'{}'::uuid[]` | Helpers riding along, as resources(kind = 'staff'); the driver is driver_id |
| `assigned_at` | timestamp with time zone |  |  |  |
| `dispatched_at` | timestamp with time zone |  |  |  |
| `started_at` | timestamp with time zone |  |  |  |
| `completed_at` | timestamp with time zone |  |  |  |
| `failure_reason` | text |  |  |  |
| `attempt` | integer | yes | `1` | Which try this is. A failed run is never edited back to life — a retry is a new row with attempt + 1 |
| `created_by` | uuid |  |  | → [users](#users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((attempt >= 1) AND (attempt <= 20)))`
- Check: `CHECK (((contact_name IS NULL) OR (length(contact_name) <= 80)))`
- Check: `CHECK (((contact_phone IS NULL) OR (contact_phone ~ '^[6-9][0-9]{9}$'::text)))`
- Check: `CHECK (((failure_reason IS NULL) OR ((length(failure_reason) >= 3) AND (length(failure_reason) <= 500))))`
- Check: `CHECK (((instructions IS NULL) OR (length(instructions) <= 1000)))`
- Check: `CHECK (((landmark IS NULL) OR (length(landmark) <= 120)))`
- Check: `CHECK (((lat IS NULL) = (lng IS NULL)))`
- Check: `CHECK (((length(btrim(address)) >= 5) AND (length(btrim(address)) <= 300)))`
- Check: `CHECK (((status = 'delivered'::text) = (completed_at IS NOT NULL)))`
- Check: `CHECK (((status = 'failed'::text) = (failure_reason IS NOT NULL)))`
- Check: `CHECK (((status = ANY (ARRAY['scheduled'::text, 'cancelled'::text, 'failed'::text])) OR (driver_id IS NOT NULL)))`
- Check: `CHECK ((kind = ANY (ARRAY['delivery'::text, 'pickup'::text])))`
- Check: `CHECK ((status = ANY (ARRAY['scheduled'::text, 'assigned'::text, 'dispatched'::text, 'out_for_delivery'::text, 'delivered'::text, 'failed'::text, 'cancelled'::text])))`
- Check: `CHECK ((window_to > window_from))`
- Index: `CREATE INDEX ON delivery_runs USING btree (booking_id, created_at DESC)`
- Index: `CREATE INDEX ON delivery_runs USING btree (driver_id, window_from) WHERE ((driver_id IS NOT NULL) AND (status <> ALL (ARRAY['delivered'::text, 'failed'::text, 'cancelled'::text])))`
- Index: `CREATE UNIQUE INDEX ON delivery_runs USING btree (booking_id, kind) WHERE (status <> ALL (ARRAY['failed'::text, 'cancelled'::text]))`
- Index: `CREATE INDEX ON delivery_runs USING btree (vendor_id, completed_at) WHERE (status = 'delivered'::text)`
- Index: `CREATE INDEX ON delivery_runs USING btree (vendor_id, window_from) WHERE (status <> ALL (ARRAY['delivered'::text, 'failed'::text, 'cancelled'::text]))`
- Index: `CREATE INDEX ON delivery_runs USING btree (vendor_id, window_from DESC)`

</details>

### event_budget_categories

Budget headings a customer splits an event under (tent, catering, …). Per event, not global.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `event_id` | uuid | yes |  | → [events](#events).id |
| `name` | text | yes |  |  |
| `limit_paise` | bigint |  |  | What the customer means to cap this heading at. NULL means no cap set yet. |
| `sort_order` | integer | yes | `0` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 60)))`
- Check: `CHECK (((limit_paise IS NULL) OR (limit_paise >= 0)))`
- Unique: `UNIQUE (event_id, name)`

</details>

### event_expenses

Planned and real spending against an event. A row with booking_id mirrors a real booking and is maintained by the server.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `event_id` | uuid | yes |  | → [events](#events).id |
| `category_id` | uuid |  |  | → [event_budget_categories](#event_budget_categories).id |
| `title` | text | yes |  |  |
| `estimated_paise` | bigint | yes | `0` | The guess made while planning. |
| `actual_paise` | bigint | yes | `0` | What it actually came to. |
| `paid_paise` | bigint | yes | `0` | How much of it has been handed over so far. |
| `spent_on` | date |  |  |  |
| `vendor_id` | uuid |  |  | → [vendors](#vendors).id |
| `booking_id` | uuid |  |  | → [bookings](#bookings).id |
| `note` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `receipt_photo_id` | text |  |  | Cloudinary public id of the receipt photo, in the customer's own private folder. NULL means none attached. |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)))`
- Check: `CHECK (((note IS NULL) OR (length(note) <= 500)))`
- Check: `CHECK (((receipt_photo_id IS NULL) OR (length(receipt_photo_id) <= 255)))`
- Check: `CHECK ((actual_paise >= 0))`
- Check: `CHECK ((estimated_paise >= 0))`
- Check: `CHECK ((paid_paise <= GREATEST(actual_paise, estimated_paise)))`
- Check: `CHECK ((paid_paise >= 0))`
- Index: `CREATE INDEX ON event_expenses USING btree (category_id) WHERE (category_id IS NOT NULL)`
- Index: `CREATE INDEX ON event_expenses USING btree (event_id, created_at DESC)`
- Index: `CREATE UNIQUE INDEX ON event_expenses USING btree (booking_id) WHERE (booking_id IS NOT NULL)`

</details>

### event_tasks

Checklist for an event: book the tent, confirm the guest list. Owned through its event.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `event_id` | uuid | yes |  | → [events](#events).id |
| `title` | text | yes |  |  |
| `category` | text |  |  |  |
| `due_on` | date |  |  |  |
| `priority` | text | yes | `'normal'::text` |  |
| `done_at` | timestamp with time zone |  |  | When it was ticked off. NULL means still pending. |
| `note` | text |  |  |  |
| `sort_order` | integer | yes | `0` |  |
| `reminded_at` | timestamp with time zone |  |  | When a reminder was last sent, so the sweep does not send the same one twice. |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((category IS NULL) OR (length(category) <= 40)))`
- Check: `CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)))`
- Check: `CHECK (((note IS NULL) OR (length(note) <= 500)))`
- Check: `CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text])))`
- Index: `CREATE INDEX ON event_tasks USING btree (event_id, due_on, sort_order)`
- Index: `CREATE INDEX ON event_tasks USING btree (due_on) WHERE (done_at IS NULL)`

</details>

### handover_codes

One-time codes the customer reads out at a handover, delivery or return; a new one replaces the unused one

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `phase` | text | yes |  |  |
| `code_hash` | text | yes |  |  |
| `expires_at` | timestamp with time zone | yes |  |  |
| `attempts` | integer | yes | `0` |  |
| `used_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((attempts >= 0))`
- Check: `CHECK ((phase = ANY (ARRAY['handover'::text, 'delivery'::text, 'return'::text])))`
- Index: `CREATE UNIQUE INDEX ON handover_codes USING btree (booking_id, phase) WHERE (used_at IS NULL)`

</details>

### inspiration_categories

Headings for the inspiration gallery (mandap, stage, lighting …). Both languages, because the apps are bilingual.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `key` | text | yes |  |  |
| `name_en` | text | yes |  |  |
| `name_hi` | text | yes |  |  |
| `sort_order` | integer | yes | `0` |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((length(btrim(name_en)) >= 1) AND (length(btrim(name_en)) <= 60)))`
- Check: `CHECK (((length(btrim(name_hi)) >= 1) AND (length(btrim(name_hi)) <= 60)))`
- Check: `CHECK ((key ~ '^[a-z][a-z0-9_]{1,30}$'::text))`
- Unique: `UNIQUE (key)`

</details>

### inspiration_items

Gallery pictures with their heading and tags. Written by admins; customers only ever read published rows.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `category_id` | uuid | yes |  | → [inspiration_categories](#inspiration_categories).id |
| `title` | text | yes |  |  |
| `description` | text |  |  |  |
| `public_id` | text | yes |  |  |
| `width` | integer | yes |  |  |
| `height` | integer | yes |  |  |
| `blurhash` | text |  |  |  |
| `tags` | text[] | yes | `'{}'::text[]` |  |
| `is_published` | boolean | yes | `false` | Drafts are invisible to customers. Only an admin route can set this. |
| `created_by` | uuid |  |  | → [admin_users](#admin_users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((blurhash IS NULL) OR (length(blurhash) <= 100)))`
- Check: `CHECK (((description IS NULL) OR (length(description) <= 1000)))`
- Check: `CHECK (((height >= 1) AND (height <= 20000)))`
- Check: `CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)))`
- Check: `CHECK (((length(public_id) >= 1) AND (length(public_id) <= 255)))`
- Check: `CHECK (((width >= 1) AND (width <= 20000)))`
- Index: `CREATE INDEX ON inspiration_items USING btree (category_id, created_at DESC) WHERE is_published`
- Index: `CREATE INDEX ON inspiration_items USING gin (to_tsvector('simple'::regconfig, ((title || ' '::text) || COALESCE(description, ''::text))))`
- Index: `CREATE INDEX ON inspiration_items USING gin (tags)`

</details>

### inspiration_saves

Pictures a customer kept, with their own note. Owned by the customer; the primary key makes a duplicate save impossible.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `customer_id` | uuid | yes |  | primary key; → [users](#users).id |
| `item_id` | uuid | yes |  | primary key; → [inspiration_items](#inspiration_items).id |
| `note` | text |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((note IS NULL) OR (length(note) <= 500)))`
- Index: `CREATE INDEX ON inspiration_saves USING btree (customer_id, created_at DESC)`

</details>

### invoice_counters

Next invoice number per series (a vendor or EventSeva, per financial year); numbers never repeat or skip

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `series` | text | yes |  | primary key |
| `last` | integer | yes | `0` |  |

### invoices

Invoices as issued: to the customer in the vendor's name, and EventSeva's commission invoice to the vendor

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `booking_id` | uuid | yes |  | → [bookings](#bookings).id |
| `kind` | text | yes |  |  |
| `number` | text | yes |  |  |
| `issued_at` | timestamp with time zone | yes | `now()` |  |
| `data` | jsonb | yes |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((kind = ANY (ARRAY['customer'::text, 'commission'::text])))`
- Unique: `UNIQUE (booking_id, kind)`
- Unique: `UNIQUE (number)`

</details>

### payment_orders

A Razorpay order paying several bookings of one checkout at once; payments rows with order_group_id are its share per booking

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `customer_id` | uuid | yes |  | → [users](#users).id |
| `checkout_id` | uuid | yes |  | → [checkouts](#checkouts).id |
| `razorpay_order_id` | text | yes |  |  |
| `razorpay_payment_id` | text |  |  |  |
| `amount_paise` | integer | yes |  |  |
| `currency` | text | yes | `'INR'::text` |  |
| `status` | text | yes | `'created'::text` |  |
| `checked_at` | timestamp with time zone |  |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `paid_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((amount_paise > 0))`
- Check: `CHECK ((currency = 'INR'::text))`
- Check: `CHECK ((status = ANY (ARRAY['created'::text, 'paid'::text, 'replaced'::text])))`
- Unique: `UNIQUE (razorpay_order_id)`
- Unique: `UNIQUE (razorpay_payment_id)`
- Index: `CREATE INDEX ON payment_orders USING btree (checkout_id)`
- Index: `CREATE INDEX ON payment_orders USING btree (created_at) WHERE (status = 'created'::text)`

</details>

### platform_settings

One row (id = 1): the money and invoice settings super admins can change without a deploy

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | smallint | yes | `1` | primary key |
| `advance_percent` | integer | yes |  |  |
| `commission_percent` | integer | yes |  |  |
| `cash_dues_limit_paise` | integer | yes |  |  |
| `cancellation` | jsonb | yes |  | Default cancellation policy for categories that do not set their own; bookings keep their own snapshot |
| `platform_name` | text | yes |  |  |
| `platform_address` | text |  |  |  |
| `platform_gstin` | text |  |  |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `updated_by` | uuid |  |  | The admin who last saved; every change is also in admin_audit_log |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((advance_percent > 0) AND (advance_percent <= 100)))`
- Check: `CHECK (((commission_percent >= 0) AND (commission_percent <= 100)))`
- Check: `CHECK (((length(platform_name) >= 2) AND (length(platform_name) <= 120)))`
- Check: `CHECK (((platform_address IS NULL) OR (length(platform_address) <= 300)))`
- Check: `CHECK (((platform_gstin IS NULL) OR (platform_gstin ~ '^[0-9A-Z]{15}$'::text)))`
- Check: `CHECK ((cash_dues_limit_paise >= 0))`
- Check: `CHECK ((commission_percent <= advance_percent))`
- Check: `CHECK ((id = 1))`

</details>

### service_bundles

A vendor's package of several services (e.g. car + decoration): mandatory items, optional discount

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid |  |  | → [vendors](#vendors).id; The vendor who owns this bundle; NULL for an EventSeva package, which may span vendors |
| `name` | text | yes |  |  |
| `description` | text |  |  |  |
| `discount_percent` | integer | yes | `0` |  |
| `items` | jsonb | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `name_hi` | text |  |  |  |
| `description_hi` | text |  |  |  |
| `event_type` | text |  |  | Occasion an EventSeva package is sold for (wedding, birthday …); NULL for vendor bundles |
| `sort_order` | integer | yes | `0` |  |
| `created_by` | uuid |  |  | Admin who created an EventSeva package; vendor bundles leave it NULL |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((description_hi IS NULL) OR (length(description_hi) <= 500)))`
- Check: `CHECK (((discount_percent >= 0) AND (discount_percent <= 50)))`
- Check: `CHECK (((length(name) >= 2) AND (length(name) <= 80)))`
- Check: `CHECK (((name_hi IS NULL) OR ((length(name_hi) >= 2) AND (length(name_hi) <= 80))))`
- Check: `CHECK (((vendor_id IS NOT NULL) OR ((name_hi IS NOT NULL) AND (event_type IS NOT NULL))))`
- Check: `CHECK ((length(description) <= 500))`
- Index: `CREATE INDEX ON service_bundles USING btree (event_type, sort_order) WHERE ((vendor_id IS NULL) AND is_active)`
- Index: `CREATE INDEX ON service_bundles USING btree (vendor_id) WHERE is_active`

</details>

### service_config_history

Every change a vendor made to a service's price, rules, questions, plans or event types (bookings keep their own snapshot)

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('service_config_history_id_seq'::regclass)` | primary key |
| `service_id` | uuid | yes |  | → [services](#services).id |
| `version` | integer | yes |  |  |
| `changed_by` | uuid |  |  | → [users](#users).id |
| `changes` | jsonb | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Unique: `UNIQUE (service_id, version)`

</details>

### vendor_expense_events

Every write to a vendor's expense book, in order. Append-only, enforced by a trigger; survives the deletion of the expense itself

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('vendor_expense_events_id_seq'::regclass)` | primary key |
| `expense_id` | uuid | yes |  |  |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `event` | text | yes |  |  |
| `actor_id` | uuid |  |  |  |
| `data` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((event = ANY (ARRAY['recorded'::text, 'changed'::text, 'removed'::text])))`
- Index: `CREATE INDEX ON vendor_expense_events USING btree (expense_id, id)`
- Index: `CREATE INDEX ON vendor_expense_events USING btree (vendor_id, id DESC)`

</details>

### vendor_recurring_expenses

A cost that repeats monthly. The sweep writes an ordinary vendor_expenses row from it; nothing downstream can tell the two apart.

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | yes | `gen_random_uuid()` | primary key |
| `vendor_id` | uuid | yes |  | → [vendors](#vendors).id |
| `category` | text | yes |  |  |
| `amount_paise` | integer | yes |  |  |
| `day_of_month` | integer | yes |  | Clamped to the last day of a short month, so the 31st falls on the 28th in February rather than being skipped. |
| `payee` | text |  |  |  |
| `note` | text |  |  |  |
| `payment_method` | text | yes | `'cash'::text` |  |
| `starts_on` | date | yes |  |  |
| `ends_on` | date |  |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_by` | uuid | yes |  | → [users](#users).id |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK (((amount_paise > 0) AND (amount_paise <= 100000000)))`
- Check: `CHECK (((day_of_month >= 1) AND (day_of_month <= 31)))`
- Check: `CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))`
- Check: `CHECK (((note IS NULL) OR (length(note) <= 300)))`
- Check: `CHECK (((payee IS NULL) OR ((length(btrim(payee)) >= 1) AND (length(btrim(payee)) <= 120))))`
- Check: `CHECK ((category = ANY (ARRAY['staff'::text, 'delivery'::text, 'transport'::text, 'fuel'::text, 'rent'::text, 'utilities'::text, 'purchase'::text, 'repair'::text, 'maintenance'::text, 'marketing'::text, 'food'::text, 'packaging'::text, 'tax'::text, 'other'::text])))`
- Check: `CHECK ((payment_method = ANY (ARRAY['cash'::text, 'upi'::text, 'bank'::text, 'card'::text, 'other'::text])))`
- Index: `CREATE INDEX ON vendor_recurring_expenses USING btree (vendor_id) WHERE is_active`

</details>

### webhook_events

Payment webhooks by provider event id: duplicates are answered without running twice; failures keep their error and are retried by the provider

| Column | Type | Required | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | yes | `nextval('webhook_events_id_seq'::regclass)` | primary key |
| `provider` | text | yes | `'razorpay'::text` |  |
| `event_id` | text | yes |  |  |
| `event` | text | yes |  |  |
| `payload` | jsonb | yes |  |  |
| `status` | text | yes | `'received'::text` |  |
| `result` | text |  |  | What the event did, e.g. confirmed, refunded, already_done, amount_mismatch |
| `attempts` | integer | yes | `0` |  |
| `last_error` | text |  |  |  |
| `received_at` | timestamp with time zone | yes | `now()` |  |
| `processed_at` | timestamp with time zone |  |  |  |

<details><summary>Rules and indexes</summary>

- Check: `CHECK ((attempts >= 0))`
- Check: `CHECK ((status = ANY (ARRAY['received'::text, 'processed'::text, 'ignored'::text, 'failed'::text])))`
- Unique: `UNIQUE (provider, event_id)`
- Index: `CREATE INDEX ON webhook_events USING btree (received_at) WHERE (status = ANY (ARRAY['received'::text, 'failed'::text]))`

</details>
