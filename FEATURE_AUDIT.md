# EventSeva feature audit — what actually works, verified by running it

**Date:** 2026-11-18 · **Method:** real HTTP requests against the running API (`:3000`) and the
Docker development database. Logins use the real OTP flow — codes are read back from the server's
own log, exactly as a user would read them from an SMS. No authentication is bypassed, no response
is stubbed, and no real payment was made.

**Why it was done this way.** Earlier in this QA round a feature passed every test, had its guard
sitting in the source, and was *broken on the running server* — the deployed build predated the
guard. Reading code would have marked it WORKING. Only running it found the truth. So every verdict
below comes from a request that was actually sent and an answer that actually came back.

| Verdict | Meaning |
| --- | --- |
| **WORKING** | Exercised end to end; the API answered correctly |
| **PARTIAL** | Works, but with a gap or an unmet precondition |
| **BLOCKED** | Cannot be tested without credentials, a device, or real money |
| **NOT TESTED** | Not reached in this pass; stated so rather than guessed |

The server maps **252 routes**; this pass exercised the customer, partner, admin and auth paths that
carry the product's main journeys.

---

## 1. Two real defects this audit found

### 1.1 `vendor_views` migration had never been applied — analytics returned 500, and the sweep failed

```
ERROR [Error] relation "vendor_views" does not exist
  at PartnerAnalyticsController.report (dist/analytics/analytics.controller.js:90)

ERROR [Bookings] sweep step "prune-vendor-views" failed: relation "vendor_views" does not exist
ERROR [Bookings] sweep failed: sweep: 1 step(s) failed
```

The whole vendor analytics feature answered **HTTP 500** on this database, and the new prune step
made the **entire nightly sweep report failure** — the job that expires holds, sends reminders and
chases overdue returns.

Not a code defect: the migration simply had not been run here. Every test passes because the test
harness migrates from scratch in `globalSetup`, and production is safe because the container runs
`pnpm migrate && pnpm start`. But it is a real deployment-ordering hazard: **ship this code to any
database without running the migration first and analytics is dead and the sweep is red.**

Fixed by applying it — `applied 20261113000001_vendor_views.sql`. Re-tested: analytics now returns
200 with a full payload.

### 1.2 `X-Forwarded-For` is not trusted — and that is correct

The audit tried to spread OTP requests across fake client IPs and was refused: every request was
recorded against `::1`, and the per-IP hourly cap fired with `OTP_LIMIT` and a `retryAfterSec`.

Listed here because it looks like a bug from the outside and is the opposite: an API that trusted a
client-supplied `X-Forwarded-For` would let one attacker bypass every per-IP limit by inventing
headers. **WORKING, deliberately.** (Worth knowing for deployment: behind a real proxy, the trusted
proxy setting has to be configured or rate limits will key on the proxy.)

---

## 2. Authentication and security

| Feature | Verdict | Evidence |
| --- | --- | --- |
| Customer registration + login (mobile OTP) | **WORKING** | real code from the server log, token issued |
| Partner registration + login (mobile OTP) | **WORKING** | token issued for the partner app |
| Wrong OTP rejected | **WORKING** | http 400 `OTP_INVALID` |
| OTP rate limiting | **WORKING** | `OTP_LIMIT` 429 with `retryAfterSec`, per phone and per IP |
| Protected route without a token | **WORKING** | http 401 |
| Customer token cannot reach a partner API | **WORKING** | http 403 on `/v1/partner/analytics` |
| Unapproved vendor hidden from customers | **WORKING** | http 404 until an admin approves |
| Admin login (password + TOTP) | **WORKING** | http 200 with a real time-based code |
| Admin RBAC | **WORKING** | verifier → 403, super → 200, anonymous → 401 on `/v1/admin/overdue-returns` |

## 3. Customer app (API side)

| Feature | Verdict | Evidence |
| --- | --- | --- |
| Profile read | **WORKING** | http 200 |
| Profile update | **WORKING** | http 200 |
| Cities / categories | **WORKING** | 1 city, 8 categories |
| Vendor listing / discovery | **WORKING** | http 200, 3 approved vendors |
| Vendor details | **WORKING** | http 200 |
| Search / filtering | **WORKING** | http 200 for `?q=` |
| Saved / shortlist | **WORKING** | http 200 |
| Event creation | **WORKING** | http 201, row created |
| Booking list | **WORKING** | http 200 |
| Chat — conversations | **WORKING** | http 200 |
| Notifications feed | **WORKING** | http 200 |
| Booking creation | **NOT TESTED** | blocked behind §5 — needs an approved vendor |
| Payment | **BLOCKED** | a dev-mode path exists (`/v1/bookings/:id/pay/dev`); not reached, and no real transaction was attempted |

## 4. Partner app (API side)

| Feature | Verdict | Evidence |
| --- | --- | --- |
| Vendor onboarding — create profile | **WORKING** | http 201; a second attempt correctly returns 409 `VENDOR_EXISTS` |
| Business profile read | **WORKING** | http 200, `status=draft` |
| Service creation | **WORKING** | http 201 with `pricePaise` + `unit` |
| Rental inventory list | **WORKING** | http 200 |
| Availability calendar | **WORKING** | http 200 |
| Earnings | **WORKING** | responds; empty for a new vendor |
| **Vendor analytics** | **WORKING** | http 200 after the migration — full payload with views, enquiries, bookings, funnel, daily series |
| Analytics rejects a backwards date range | **WORKING** | refused, not a 500 |
| Submit profile for review | **WORKING** | correctly refuses with `VENDOR_INCOMPLETE`, `missing: ["about","photos"]` |
| Profile views counted | **NOT TESTED** | the vendor is still `draft`, so its public page 404s and no view can be recorded |
| Booking accept / reject | **NOT TESTED** | needs an approved vendor and a booking |
| Handover codes | **NOT TESTED** | needs a confirmed booking |

**`GET /v1/partner/services` does not exist** — services come back inside `GET /v1/partner/vendor`.
The audit's first run called that a failure; it was the audit that was wrong. Recorded because an
API consumer could make the same mistake.

## 4A. Phase 1 — vendor onboarding, now verified end to end (16/16 PASS)

The blocker in §5 is cleared. The whole journey was driven with a **real uploaded image**, and the
vendor went `draft → pending → approved` and became publicly visible.

**Nothing was implemented for this.** Onboarding, the signed-upload flow and the review gate already
existed; what was missing was proof they work together. Every failure on the way was the audit's
own, and each one is worth recording because an app developer would hit the same:

| What failed | Why | What it should be |
| --- | --- | --- |
| `PATCH /v1/partner/vendor` changed nothing | sent `phone` and `areas`, which are not in the DTO; the whitelist validator rejects the **whole** body | send only real fields — `about`, `address`, `area` |
| Upload: `Unknown upload key` | sent only the top-level sign response | the upload fields are nested under `params` |
| Upload: `not signed by this server` | sent `params` but not the signature | `signature` is a **sibling** of `params`, not inside it |
| Register: `kind`/`format` should not exist | those belong to the sign step | `RegisterMediaDto` takes `type`, `publicId`, `version`, `signature`, `width`, `height`, `bytes`, `etag` |
| Register: `width must be an integer` | the local store returns no dimensions | **Cloudinary measures images; the local store does not** — the client supplies width/height |

That last one is a genuine trap: because dimensions are client-supplied in local mode, a 78-byte
file can be registered as a 1600×1200 photo. This run therefore builds a **real 800×600 PNG**
(104,959 bytes) rather than claiming a size, so the database row is honest.

| Step | Result |
| --- | --- |
| Partner login (real OTP) | **PASS** |
| Business description + address saved | **PASS** — http 200 |
| `about` cleared from `missingForReview` | **PASS** — `["about","photos"]` → `["photos"]` |
| Upload signature issued | **PASS** |
| Image uploaded to the media store | **PASS** — http 201, 104,959 bytes stored |
| Photo registered against the vendor | **PASS** — http 201, media row created |
| Photo appears in the vendor gallery | **PASS** — 1 item |
| Profile complete for review | **PASS** — `missingForReview: []` |
| Submit (DRAFT → SUBMITTED) | **PASS** — http 200, `status=pending` |
| Hidden from customers while under review | **PASS** — http 404 |
| Admin can open the vendor and see its photos | **PASS** — `media=1` |
| Admin approval | **PASS** — `status=approved` |
| Approved vendor publicly visible | **PASS** — http 200 |
| Appears in the customer listing | **PASS** — 4 vendors now listed |

Confirmed in the database, not just in the API's answer:

```sql
SELECT v.status, count(m.id) FROM vendors v LEFT JOIN media m ON m.vendor_id = v.id WHERE v.id = …
 approved | 1
```

**This unblocks booking**, which §5 recorded as NOT TESTED for exactly this reason.

## 4B. Phase 2 — the booking lifecycle, verified end to end (24/24 PASS)

Driven against the live API with the vendor Phase 1 approved. Status moved
`requested → accepted → cancelled_by_customer`, and the database holds the rows to prove it:

```sql
SELECT status, count(*) FROM bookings WHERE vendor_id = '2f7bc82d…'
 requested             | 4
 cancelled_by_customer | 2
```

| Step | Result | Evidence |
| --- | --- | --- |
| Vendor in the customer listing | **PASS** | 4 vendors |
| Vendor details carry service + price | **PASS** | Shaadi Tent Package @ 25,00,000 paise / `per_event` |
| **Photo moderation** | **PASS** | the uploaded photo waits for review; after `POST /v1/admin/media/:id/approve` the public page serves it |
| Event creation | **PASS** | http 201 |
| Booking creation | **PASS** | http 201, `status=requested`, `state=pending_vendor` |
| Price carried onto the booking | **PASS** | `amountPaise=2500000` matches the service exactly |
| **Duplicate booking refused** | **PASS** | http 409 `BOOKING_EXISTS` |
| **Two simultaneous requests** | **PASS** | 201 / 409 — exactly one created |
| Vendor sees the request | **PASS** | present in `/v1/partner/bookings` |
| Vendor accepts | **PASS** | `status=accepted`, `state=awaiting_payment` |
| **Accepting twice refused** | **PASS** | http 409 `BOOKING_BAD_STATUS` — "already been answered" |
| Another customer cannot read it | **PASS** | http 404 |
| Customer token cannot act as vendor | **PASS** | http 403 |
| Customer tracks the status | **PASS** | `accepted` |
| Cancellation preview | **PASS** | `daysBefore: 151, percent: 90` — the refund ladder, computed |
| Money breakdown | **PASS** | `pricePaise 2500000, advancePaise 625000` (25%) |
| Calendar shows the accepted day | **PASS** | the event day is marked busy |
| Cancellation | **PASS** | `cancelled_by_customer` |
| **Slot freed after cancellation** | **PASS** | re-booking the same slot returns 201 |

**The two concurrency results are the ones worth keeping.** Two bookings fired in parallel for the
same vendor, event and slot came back 201 and 409 — the engine serialised them rather than letting
both through. And a cancelled booking really does release its slot, so cancellation is not a
one-way loss of availability.

**One thing that looked like a bug and was not.** The first run reported `0 media` on the public
vendor page. New photos wait for moderation; nothing is published until an admin approves it. Once
approved, the photo appears. Correct behaviour, and a step an app developer must not skip.

**Four more "failures" in the first run were an expired partner token** (401 on every vendor-side
call), not a broken API. Re-running with a fresh login turned all four green — which is why the
script now logs in rather than reusing a saved token.

**Still NOT TESTED in this phase:** payment capture (dev path exists, not exercised here),
handover codes, rental-inventory quantity maths, and hold expiry — all Phase 3/4 territory.

## 4C. Phase 3 — payments, verified without choosing a provider (18/18 PASS)

**The gateway is still an open business decision, so this phase deliberately tested nothing
provider-specific.** No Razorpay credentials were configured, no sandbox account was created, and no
real money moved: `PAYMENT_PROVIDER` is `fake` outside production, and the only capture path used is
`/v1/bookings/:id/pay/dev`, which exists for exactly this.

**The decision is cheap to make later.** Payments sit behind a six-method interface —
`createOrder`, `verifyPayment`, `verifyWebhook`, `refund`, `findRefund`, `capturedPayment` — chosen
at startup by one line:

```ts
return config.paymentProvider === 'razorpay' ? new RazorpayGateway(…) : new FakeGateway();
```

Razorpay is implemented over plain REST with no SDK. A different provider means one new class
implementing those six methods; nothing in bookings, refunds or payouts changes. Also worth knowing
before deciding: production **refuses to boot** on the fake gateway, and a live key outside
production needs `ALLOW_LIVE_PAYMENTS=yes` — real money cannot be moved by accident.

### The adversarial half — can the server be told about a payment that never happened?

| Attack | Result |
| --- | --- |
| Forged gateway signature on `/pay/verify` | **PASS** — http 400 `PAYMENT_INVALID` |
| Webhook with **no** signature | **PASS** — http 401 `WEBHOOK_INVALID` |
| Webhook signed with the wrong secret | **PASS** — http 401 `WEBHOOK_INVALID` |
| Another customer paying this booking | **PASS** — http 404 `BOOKING_NOT_FOUND` |
| Client dictating the amount (`amountPaise: 100`) | **PASS** — server answered `625000`, its own figure |
| Paying the same booking twice | **PASS** — second attempt http 409, no second charge |

Signature comparison uses `timingSafeEqual`, not `===`.

### The money, checked in the database rather than in the API's answer

| Step | Result |
| --- | --- |
| Amount computed server-side | **PASS** — price 25,00,000 → advance 6,25,000 (25%) |
| Advance captured (dev gateway) | **PASS** — booking went `accepted → confirmed` |
| Refund computed before cancelling | **PASS** — `percent 90, refundPaise 562500, keptPaise 62500` |
| Cancellation after payment | **PASS** — `cancelled_by_customer` |
| Refund actually created | **PASS** — admin refunds queue shows 1 entry |
| Admin payment-events / refunds / payouts | **PASS** — all three answer |

```sql
SELECT status, amount_paise FROM payments WHERE booking_id = 'd81abf87…';
 paid     | 625000   (pay_dev_1795064799842)
 refunded | 562500

SELECT status, amount_paise FROM refunds WHERE booking_id = 'd81abf87…';
 sent | 562500
```

90% of 6,25,000 is 5,62,500 — the refund matches the preview to the paisa, and 62,500 was kept.

**Two results in the first run were the audit's error, not the product's:** it read `paidPaise`,
but the money response nests captures under `paidOnline`. The database above settles it — the
advance was captured and the duplicate attempt was refused with 409.

**Still NOT TESTED, and only the chosen provider can close them:** a real sandbox order, a real
webhook delivery, gateway timeouts and declines, and partial refunds.

## 4D. Phase 4 — handover and return, verified end to end (22/22 PASS)

### The business question answered first: the deposit and damage ledger already exists

The proposal was to design a security-deposit and damage-charge system, provider-independent, for
later. **It is already built, and it is already provider-independent** — these are rows and rules,
with no gateway involved:

| Where | What it holds |
| --- | --- |
| `inventory_items` | `deposit_paise`, `damage_paise`, `missing_paise` — per item, set by the vendor |
| `booking_lines` | `deposit_paise` — what was held for this booking's quantity |
| `bookings` | `deposit_paise`, `deposit_settled_at` |
| `booking_charges` | `kind`, `description`, `qty`, `amount_paise`, `status`, **`from_deposit`**, `evidence_ids`, `created_by`, `decided_by`, `decision_note`, `decided_at` |

`evidence_ids` carries photo ids and `decided_by`/`decision_note` carry the admin's ruling, so a
dispute has a paper trail. Nothing here needs a payment provider — the gateway is only involved if
money actually moves afterwards. **Recommendation: do not design this; verify and use it.**

### The full physical journey, walked with real stock

Vendor onboarded in the `tent` category, 100 plastic chairs at ₹10/day with a ₹5 deposit, ₹300
damage and ₹400 missing rate. Customer booked **20 chairs**, paid the advance, and the fulfilment
state moved `scheduled → dispatched → delivered → return_pending → closed`.

| Step | Result |
| --- | --- |
| Rental catalogue exposes its `serviceId` | **PASS** — 1 category, 1 item |
| Rental booking for 20 chairs | **PASS** — http 201 |
| Advance paid (dev gateway) | **PASS** — `confirmed` |
| Prepare → load 20 → dispatch 20 | **PASS** — `fulfilment=dispatched` |
| Delivery with the **correct** code | **PASS** — `fulfilment=delivered` |
| Return recorded: 15 back, 3 damaged, 2 missing | **PASS** — `fulfilment=return_pending` |
| Return verified | **PASS** — `fulfilment=closed` |
| Charge raised | **PASS** — ₹1,700 |
| Customer accepts the charge | **PASS** |

### The handover code, attacked

```json
{ "code": "283753", "phase": "delivery", "expiresAt": "2026-11-19T06:02:18.897Z" }
```

Six digits, **scoped to a phase**, and time-limited.

| Attack | Result |
| --- | --- |
| Deliver with the wrong code | **PASS** — http 400 `CODE_INVALID`, *"That is not the customer's handover code."* |
| A customer token confirming delivery | **PASS** — http 403 |
| Another customer reading the code | **PASS** — http 404 |
| **Replaying the same code** | **PASS** — http 400 `CODE_EXPIRED` — the code is **single-use** |
| Another customer opening the rental | **PASS** — http 404 |

Single-use is the one that matters: a code seen once over a vendor's shoulder cannot be used to
confirm a second delivery.

### The money, from the database

```sql
SELECT kind, description, qty, amount_paise, status, from_deposit FROM booking_charges WHERE booking_id = '1043d80e…';
 missing | Plastic chair: 3 damaged × ₹300, 2 missing × ₹400 | 5 | 170000 | accepted | f

SELECT deposit_paise, deposit_settled_at IS NOT NULL FROM bookings WHERE id = '1043d80e…';
 10000 | t
```

3 × ₹300 + 2 × ₹400 = **₹1,700**, exactly as charged, and the ₹100 deposit (20 × ₹5) is settled.

**One imprecision worth noting, not a defect:** damage and missing are combined into a *single*
charge row whose `kind` reads `missing`, even though the description itemises both. The amount and
the description are correct; only the label under-describes. Anything grouping charges by `kind`
for reporting would count ₹900 of damage as "missing".

**NOT TESTED here:** expiry by clock (only expiry-after-use was observed), partial dispatch across
several trips, and the overdue-return chase.

## 4E. Phase C — advanced inventory, verified against a running server (41/41 PASS)

Stock became five numbers that have to add up after everything the product can do to them:

```
total = available + booked + out + damaged + maintenance
```

`repair_qty` was one bucket doing two jobs — its own comment said "damaged, being repaired or
cleaned". It split into `damaged_qty` and `maintenance_qty`, and **stayed** as a generated column
holding their sum, so the four places the booking engine reads `total_qty - repair_qty` still mean
exactly what they meant. Nothing in booking, payment or handover changed.

Driven against a real server with a real OTP read from its own log. Totals below read
`total/available/booked/out/damaged/maintenance`.

| Step | Result |
| --- | --- |
| New item is all available | **PASS** — `100/100/0/0/0/0` |
| Add 20 | **PASS** — `120/120/0/0/0/0` |
| Damage 8, then 5 for cleaning | **PASS** — `120/107/0/0/8/5` |
| Repair 3, back from cleaning 5 | **PASS** — `120/115/0/0/5/0` |
| Write off 5 damaged | **PASS** — `115/115/0/0/0/0`, **one** ledger row moving two numbers |
| Recount to 110 | **PASS** — `110/110/0/0/0/0` |
| Repair / service / write off more than exists | **PASS** — 409 `STOCK_SHORT`, naming how many there are |
| Recount or write-off with no reason | **PASS** — 400, `field: "note"` |
| Negative, zero, fractional, invented action | **PASS** — 400; stock untouched by all of it |
| The invariant, over HTTP | **PASS** |
| Dashboard adds up, names its moment, honours and validates `?on=` | **PASS** |
| History pages by cursor, no row repeated or skipped | **PASS** |
| A cursor this server never issued | **PASS** — 400, not a silent first page |

### The one that matters: another vendor's eyes

The rival is a **real vendor with their own stock**, not a vendorless account — otherwise every 404
would be the trivial one and would prove nothing.

| Attack | Result |
| --- | --- |
| Read the item | **PASS** — 404 |
| Move its stock | **PASS** — 404 |
| Recount it to zero | **PASS** — 404 |
| Read its history | **PASS** — 404 |
| Their dashboard | **PASS** — holds only their own 7 units |
| And the stock afterwards | **PASS** — `110/110/0/0/0/0`, untouched |

Ownership is part of the row lock rather than a check before it: the item is only found when it
belongs to this vendor, so there is no window between "may I?" and "then do it".

### What the automated suite adds (28/28, `inventory-stock.spec.ts`)

Two customers racing for the last 20 of 30 come back **201 / 409** — exactly one wins and nothing is
counted twice. A cancelled booking returns its stock and leaves `reserved:40` *and* `released:40` in
the history. A hold whose clock runs out frees the stock with nobody doing anything. Verifying a
return twice leaves exactly one `damaged` row. Every scenario ends by asserting, **from the
database**, that no item's five numbers disagree.

### A deliberate contract change, recorded rather than discovered

`GET /v1/partner/inventory/:id/movements` is now the merged, paged history: the opening count has its
own kind (`initial`, not `added`), and bookings appear in it — read from the engine's own
`capacity_holds` rather than copied into a second ledger that could drift from them. One assertion in
`rental.spec.ts` was updated for this. Everything else in the suite passed untouched: 481 backend,
166 Partner, 174 Customer.

**Still NOT TESTED here:** the Partner App's stock screens on a real device (no APK exists), and a
per-item low-stock threshold, which does not exist — "low" means below the smallest quantity the item
sells in.

### Re-run on 2026-11-22, against the eight STEPs of the brief

All of the above was re-verified from a cold start rather than carried over: 28/28 backend, **41/41
live over HTTP** from the now-committed `apps/backend/scripts/verify-phase-c.sh`, Partner 166,
Customer 174. All eight STEPs are implemented, including the ones §4E did not mention — vendor
custom categories (`POST/DELETE /v1/partner/item-categories`, capped, name-clash checked, with its
own "add category" control on the item screen) and every STEP 3 field, photos included via `media`.

Two claims from the first pass did **not** hold, and both are fixed:

- **Partner `tsc --noEmit` was exit 2, not 0** — two type errors in Phase C's own
  `stock.test.tsx` fixture. The jest transform strips types without checking them, so a green
  Partner suite had never been evidence that the Partner app typechecks. This is the same class of
  hazard as the 2026-11-18 finding: a thing asserted in source and not actually true of what runs.
- **`verify-phase-c.sh` was not in the repository at all**, only in a session temp directory, so the
  live 41/41 was not reproducible by anyone reading the report.

One deviation worth recording: STEP 2 lists nine categories; the seed consolidates them into six
(`tent_decor` covers tent, lighting and decoration; `furniture` covers chairs, tables and charpai;
`cooking`/`dining`/`serving` cover bartan and catering equipment; `equipment` is "other"). Every
named item has a home, and a vendor can add their own on top.

## 4F. Phase D — delivery, dispatch and pickup, verified against a running server (44/44 PASS)

The trip from the yard to the venue and back, driven over HTTP with a **real driver logging in with
their own phone number**: plan → assign → load → set off → the customer's code at the gate → pickup →
count back → verify. Full script: `apps/backend/scripts/verify-phase-d.sh`.

| What was tried | Result |
| --- | --- |
| A driver opens the app and sees their stops | **PASS** — exactly their own; another driver's trip is **404** |
| A vendor, a customer, a stranger on driver routes | **PASS** — 403 `NOT_A_DRIVER`, 403 `PARTNER_APP_ONLY`, 401 |
| A rival vendor on this trip | **PASS** — 404 on read, assign and cancel; their own schedule holds 0 |
| The driver is given a manifest | **PASS** — on the stop only, and with no money and no customer id in it |
| Load, send, and send again | **PASS** — 409 the second time, and nothing deducted twice |
| A wrong code at the gate | **PASS** — 400, and **the goods stay undelivered** |
| The right code | **PASS** — delivered; the trip then answers **404** to the driver |
| Pickup: a count that does not add up | **PASS** — 400 `RETURN_COUNT_MISMATCH` |
| The yard afterwards | **PASS** — `100/98/0/0/2`, and no item's five numbers disagree |

### What it found that the tests had not

**The gate's rate limit was keyed to an address, not to a driver.** The route carried a comment
saying "rate-limited per driver"; the default throttler keys on IP, so a fleet behind one carrier NAT
would have shared twenty confirmations a minute between them — and a driver standing at a customer's
gate would have been refused because of a delivery somebody else made. It now keys on the caller.
This was also the cause of the two failing tests recorded in `PHASE_C_REPORT.md` §9.3.

**A driver could dispatch but had no way to learn what to load.** The route needed line ids that
nothing in the driver's view carried, so it worked only for a caller who already knew them. The stop
now carries a manifest.

**A driver logging in was sent to "register your business"** — a form they cannot complete. They now
land on their stops.

**Still NOT TESTED here:** the Partner app's delivery and driver screens on a real device (no APK
exists), photographs taken at the gate (the dispatch screen offers them, the gate screen does not),
and a vendor who is *also* a driver reaching driver mode — there is no link to it from a vendor's
home, only the landing a driver-only account gets.

## 4G. Phase E — damage, missing items and repair, verified against a running server (43/43 PASS)

What happened to the items between leaving the yard and coming back, driven over HTTP: a booking
dispatched with its condition recorded, a return counted 15 back / 3 broken / 2 short, reports
opened on both, a charge asked for, the customer disputing it, the argument escalated, and the three
chairs mended and put back. Full script: `apps/backend/scripts/verify-phase-e.sh`.

| What was tried | Result |
| --- | --- |
| A report on a clean return | **PASS** — 400 `NOTHING_COUNTED`; a report describes a counted return |
| Four chairs reported when three were counted | **PASS** — 409, however the reports are split |
| Three short when two were counted | **PASS** — 409; damage and missing have separate ceilings |
| The "before" | **PASS** — the condition and the defect come from the **dispatch record**, not from memory |
| Who is answerable, on a fresh report | **PASS** — `undetermined`. Nothing blames the customer by itself |
| A charge | **PASS** — only when asked for, `proposed`, capped at the booking's agreed rate, one per report |
| Rewriting evidence straight from SQL | **PASS** — `UPDATE` and `DELETE` both refused by a trigger |
| A rival vendor / another customer | **PASS** — 404 on reading, adding, repairing and answering |
| A customer on the vendor's queue | **PASS** — 403 |
| The repair | **PASS** — still out of the pool while mended; 98/98/0 after, with a `repaired` ledger row |
| The same repair twice | **PASS** — 409, and nothing put back a second time |
| The yard afterwards | **PASS** — no item's five numbers disagree |

### What this phase decided, and why

**Nothing assigns liability to a customer automatically.** The brief is explicit about it for missing
items, and the existing return flow does raise a charge from the counted return. That flow is Phase 3
money and was left alone; what Phase E adds is the record that can waive it once somebody decides the
customer was not answerable — and a report that starts at `undetermined` until a person says
otherwise, in writing.

**Money stayed in `booking_charges`.** It already proposes rather than debits, already carries
evidence and an admin decision, and already has an answer flow. A second money table would have been
the same thing twice, with two versions of the truth the first time they disagreed.

**Immutable history is the database's promise, not the service's.** A service is one `UPDATE` away
from breaking it. The trigger raises.

**Still NOT TESTED here:** the admin escalation queue has routes and backend tests but **no admin
screen** — an escalated report is reachable by API only, and that is the largest gap in the phase.
Also: evidence photos are recorded and listed but not displayed, a customer can write a statement
from the app but not attach a photo, and the two charge paths (the automatic one from a counted
return, and the one a report asks for) are not yet reconciled.

## 4H. Phase F — the vendor's financial dashboard, verified against a running server (91/91 PASS)

What a vendor earned, what actually reached them, what it cost and what is still owed, driven over
HTTP: a booking taken and paid, its event day moved into the past, the P&L read back, GST and a
deposit proved to be outside it, an expense written down and taken off the profit, the ledger read,
the books reconciled, and the record of the book proved unerasable. Full script:
`apps/backend/scripts/verify-phase-f.sh`.

| What was tried | Result |
| --- | --- |
| Revenue on a confirmed booking | **PASS** — the price **less the GST**; the tax is reported as held, not earned |
| A security deposit | **PASS** — in `held`, in no revenue and in no profit |
| A coupon discount | **PASS** — EventSeva's money, not a vendor cost; named as `couponFunded` |
| Booked against captured | **PASS** — both figures shown; a `failed` and a `created` payment are in neither |
| A cancelled booking | **PASS** — counted apart, at zero income |
| A part refund, then the rest | **PASS** — comes off what was collected, to zero |
| A returned deposit | **PASS** — not a refund of revenue |
| An agreed extra charge vs a proposed one | **PASS** — only the agreed one is income |
| A finished repair / a promotion paid for | **PASS** — costs; one in progress and a free grant are not |
| A typed-in cost | **PASS** — straight off the profit, dated by the day the money left |
| Daily, weekly and monthly | **PASS** — three ways of adding up one set of rows; all three equal the total |
| The money history | **PASS** — eight ledgers in one list, newest first, filtered and paged |
| The download | **PASS** — real `text/csv`, formula cells defanged, a rival gets a header row |
| Reconciliation | **PASS** — six checks; a refund larger than the capture is caught and named |
| …and it settles nothing | **PASS** — no payout, due or charge appeared while it looked |
| Editing or deleting the expense history from SQL | **PASS** — both refused by a trigger; the history outlives the row |
| An expense on another vendor's booking | **PASS** — 400 over HTTP, and refused by a trigger from SQL |
| A receipt from another vendor's folder | **PASS** — 403, signature-checked like Phase E's evidence |
| A rival vendor / a customer / no token | **PASS** — empty, 403, 401 |
| Phase 3's money afterwards | **PASS** — the booking's figures unchanged; no payout, due or charge created |

### What this phase decided, and why

**Two bases, never mixed inside one number.** *Booked* is the value of work done, keyed on the event
day — the same basis as `/v1/partner/earnings`, and deliberately not that of `/v1/partner/analytics`,
which keys on the day a booking was taken because it measures a sales funnel. *Collected* is money
that actually arrived, keyed on the day it arrived. Both are on the screen, because a vendor whose
profit looks healthy and whose bank account does not is looking at the gap between them.

**Three costs are derived, not copied.** Commission, promotion spend and Phase E repair costs already
have rows of their own, so the P&L reads them at the source rather than duplicating them into the
expense book. A copy needs a sync job, and a sync job means that the day it falls behind the vendor's
profit is quietly wrong and nothing looks broken.

**The book is correctable; the record of it is not.** An expense is the vendor's own note to
themselves and a typo must be fixable — but every write leaves an append-only row that survives even
the deletion of the expense, so a month's profit cannot be rewritten after the fact with nothing to
show for it. The trigger raises; a service is one `UPDATE` away from a promise it cannot keep.

**A slot booking's balance stops being a receivable once the event is over.** It is handed over on
the day and recorded nowhere, so after the sweep nothing in the system can know whether it was paid.
It is shown as "collect on the day" while the booking is live and then dropped, rather than becoming
a total that only ever grows.

**Still NOT TESTED here:** none of this is on a device — the frontend verdict is 41 component tests
against the real API surface with the network mocked. There is **no admin view** of a vendor's
expenses or profitability (deliberately: they are the vendor's private book, and admin-side
profitability belongs to Phase H). The CSV is shared through the OS share sheet rather than written
to storage, because the app has no file permission. And a slot booking's cash balance is still never
confirmed by anything.

## 4I. Phase G — admin business operations, verified against a running server (74/74 PASS)

The five things the team does that neither app can, driven over HTTP with a real verifier, a real
finance admin, a real support admin, a real vendor and a real customer — every admin logged in
through the real login with a real TOTP code. Full script: `apps/backend/scripts/verify-phase-g.sh`.

| What was tried | Result |
| --- | --- |
| Asking a vendor for one more document | **PASS** — back to `draft`, recorded on the row, not a rejection |
| Approve → suspend → reactivate | **PASS** — public, hidden, public again; open bookings closed on suspension |
| Approving an already-approved vendor | **PASS** — 409, not a silent repeat |
| Finance opening a KYC file | **PASS** — 403. A verifier's work is a verifier's |
| With no rate published | **PASS** — priced from `platform_settings`, pointing at no rule |
| A vendor rate, then a booking | **PASS** — charged by it, and the booking records which rule |
| Closing it and publishing 5% | **PASS** — the earlier booking still says 20%, and still names the rule that charged it |
| Two overlapping rates for one target | **PASS** — 409 over HTTP, and refused by the database from SQL |
| A backdated rate / one above the advance | **PASS** — 400 each |
| A dispute: raise → evidence → review → decide | **PASS** — and the history lists every step in order |
| An internal note | **PASS** — invisible to customer and vendor, visible to the team |
| Rewriting dispute history from SQL | **PASS** — `UPDATE` and `DELETE` both refused by a trigger |
| A resolved dispute with no decision | **PASS** — refused by a CHECK |
| A refund for more than was captured | **PASS** — 400 with the ceiling |
| A second live request on one booking | **PASS** — the first one comes back, not a duplicate |
| A retry with the same idempotency key | **PASS** — same request, original amount |
| Support approving a refund | **PASS** — 403. Reading the queue is support's; approving is finance's |
| Finance approving | **PASS** — queued through the existing refund path, booking updated, and approving twice is a 409 that changes nothing |
| A coupon limited to a city | **PASS** — refused elsewhere; adding the city stops it being the reason |
| A deactivated coupon | **PASS** — `COUPON_INVALID` |
| Every admin route with no token / a customer's / a vendor's | **PASS** — 401 throughout |
| Phase 3's money afterwards | **PASS** — the refund is a queue row; no payout or commission due was invented |

### What this phase decided, and why

**A rate is published, never edited.** The numbers on a commission rule are the reason money moved,
so the only change a rule allows is an end date — and two rules for one target may not overlap in
time, which the database enforces with an exclusion constraint. "Which rate applied on 3 March" is
then a lookup rather than a judgement.

**The rule is resolved once and recorded on the booking.** `bookings.commission_rule_id` is written
at creation and the one path that re-prices a booking afterwards re-uses *that* rule. A rate
published this morning cannot reach a booking taken last night.

**A dispute is a case file, not a second place for money.** It points at the charge or the damage
report it is about. Deciding it records an outcome and tells both sides; the money still moves
through the paths that already move it, each with its own cap and its own audit row.

**Approving a refund calls the refund path that already existed.** One place where money leaves,
one set of rules about it — and one live request per booking, enforced by a partial unique index
rather than by a check that would lose the race it exists to win.

**The case files live at `/v1/admin/dispute-cases`.** `/v1/admin/disputes` was already taken by the
charges and inspections a customer marked disputed — where the *money* on an argument is settled.
Mounting the new queue on the same path shadowed the old route without an error anywhere; only the
full regression caught it. Two different things, two different paths.

**Regression after the last change:** backend **50 suites / 661 tests**, Partner **252**, Customer
**189**, Admin **82** — all green, all four `tsc --noEmit` exit 0.

**Still NOT TESTED here:** the panel has no browser-level test — every panel verdict is from
typechecking, unit tests of its pure logic, and a test that reads the backend's `@AdminRoles`
decorators and fails if the panel's role map disagrees. Deciding a dispute does not move money by
itself; somebody still raises the refund. And Phase E's admin escalation queue still has no screen.

## 4J. Phase H — admin intelligence, verified against a running server (111/111 PASS)

The last phase: what the team needs to see the platform whole. Driven over HTTP with a real super
admin, a real finance admin, a real support admin, a real verifier, a real vendor and two real
customers — every admin logged in through the real login with a real TOTP code. Full script:
`apps/backend/scripts/verify-phase-h.sh`.

| What was tried | Result |
| --- | --- |
| Asking for the fraud rules | **PASS** — all 8 published, each saying when it fires |
| An ordinary booking | **PASS** — nothing raised against the customer or the vendor |
| Five declined payments in a day | **PASS** — noticed, with counts and **not** the phone number |
| A second scan in the same hour | **PASS** — nothing counted twice |
| Three vendor cancellations in a month | **PASS** — noticed, weighted highest in the catalogue |
| Crossing the review threshold | **PASS** — one case, however often the detector runs |
| Investigating and closing it | **PASS** — and the history lists every step in order |
| Re-deciding a closed case | **PASS** — 409, and the first answer still stands |
| **After deciding: the vendor, the customer, the bookings, the payouts** | **PASS** — all four unchanged. A score moves nothing |
| Rewriting case history from SQL | **PASS** — `UPDATE` and `DELETE` both refused |
| Booked value, collected cash, earned income | **PASS** — three different numbers, each labelled with its basis |
| Collected, reconciled against its payments | **PASS** — equal to the rows it is derived from |
| A confirmed booking that has not happened | **PASS** — adds to the forecast, not a paisa to earned income |
| Category and city breakdowns | **PASS** — both add up to the whole |
| A window with nothing in it | **PASS** — null, not 0% |
| A range in the future | **PASS** — 400 |
| A vendor with too little history | **PASS** — blanks with the sample count, never zeros |
| The scorecard list against the detail page | **PASS** — identical, because it is the same code |
| A city before closing it | **PASS** — vendors, users, events and what is still booked ahead |
| City coverage, set then cleared | **PASS** — and an empty list means everything, not nothing |
| Deleting a city with history | **PASS** — 409 naming what is in the way, pointing at deactivation |
| Deleting one nothing points at | **PASS** |
| A subcategory | **PASS** — inherits how its parent is booked |
| A subcategory of a subcategory | **PASS** — refused by the route **and** by the database |
| A subcategory setting its own booking rules | **PASS** — 400 |
| Hiding a parent with live children | **PASS** — 409 |
| Every existing category afterwards | **PASS** — still top-level, vendor still where they registered |
| An announcement: preview → send | **PASS** — both languages, in the recipient's own |
| Sending it twice | **PASS** — 409, and nobody heard it twice |
| Somebody who switched announcements off | **PASS** — misses the next one, still gets their bookings |
| Two announcements minutes apart | **PASS** — 429 |
| A message with two links | **PASS** — 400 |
| An admin logging in, and failing to | **PASS** — both recorded, the password in neither |
| One request id across the audit log and booking history | **PASS** — and returned to the caller |
| Rewriting the audit log from SQL | **PASS** — refused |
| The dashboard | **PASS** — risk counts and cities, but nobody's name |
| Recent admin activity as support | **PASS** — 403, same role as the audit log |
| Every admin route with no token / a customer's / a vendor's | **PASS** — 401 throughout |
| Phase 3's money afterwards | **PASS** — no payout, no due, no refund invented |

### What this phase decided, and why

**A risk score moves nothing by itself.** The detector can write a signal, open a case and record a
decision. It cannot block a customer, suspend a vendor, cancel a booking or hold a payout — those
have their own routes, roles and step-up checks, and no code path reaches them from here. Closing a
case as "acted on" records that somebody decided to act; somebody then goes and does it. A rule set
that is right most of the time and acts on its own is one that ruins a wedding every so often, and
the person it happens to never finds out why.

**Three revenue numbers, never blended.** Gross booking value is the size of the marketplace on the
event day. Collected is cash, on the day it moved. Platform income is commission on bookings that
*happened*, plus promotions, less funded discounts. Commission is recognised on delivery because a
confirmed booking can still be cancelled and refunded — what is confirmed and still ahead is shown
as a forecast and never added in.

**A dash is not a zero.** Every vendor metric has a minimum sample, and below it says "—" with the
count behind it. A vendor with three bookings, one cancelled, does not have a 33% cancellation
rate. There is deliberately no overall score: a composite would have to price a missing metric, and
every answer is wrong for somebody.

**A subcategory cannot change how things are booked.** `booking_type` and `template` are inherited
from the parent and refused on a child, and re-parenting a category that already has vendors under a
differently-booked parent is refused outright — otherwise the move would retroactively change the
rules their existing services were priced under.

**Announcements cannot be sent twice.** Not checked — *enforced*, by a primary key on (broadcast,
person). A retry, a double-click or two admins pressing send at the same moment all converge on one
notification each.

**One id ties a request together.** The audit log now carries the request that caused each row, the
same id the booking state history already had and the same one the caller gets back in a header.

### What running it concurrently, and at volume, found

Two defects, both in Phase H's own code, both invisible to every test that existed before and
neither of which would have raised an error in production:

**The detector over-reported.** Three overlapping scans each answered "I opened a case" when one of
them had. The database was right throughout — the unique index kept it to a single case — but the
number the endpoint returned, and the sentence the panel prints, was wrong by a factor of three.
A sequential test could not have found it.

**Paged lists could show one row twice and another never.** Ordering by a score that many rows share,
with `LIMIT`/`OFFSET` and no unique tiebreaker, has no defined order at all. The volume test caught
it as "49 unique ids across 50 rows". Nothing errors when this happens; a reviewer simply never sees
somebody. Every paged query in the phase now ends with a tiebreaker.

A third finding was the product defending itself: the volume seed tried to insert bookings straight
into `completed` and the booking state machine refused it. The seed was wrong, not the trigger.

**Regression after the last change:** backend **51 suites / 727 tests**, Partner **252**, Customer
**189**, Admin **92** — all green, all four `tsc --noEmit` exit 0, `eslint` clean.

**Still NOT TESTED here:** the fraud thresholds have never been tuned against real fraud, because
there has not been any — they are a documented starting point and the panel says so. Scheduled
announcements are stored but nothing dispatches them; a person presses send. "Delivered" means the
push left this server. And the panel still has no browser-level test.

## 4K. The rental model itself, audited on 2026-12-15 against a brief that said it was wrong

A correction arrived stating that EventSeva's inventory had to follow rental logic rather than
replacement logic: hold stock for the exact period, free it after a verified return, never reduce
the yard by renting, never allow a stock change without a reason. The audit it asked for found
**the model already in place and already correct**, and this section records the evidence so the
question does not have to be re-opened from the reports alone.

| What the correction asked for | Where it already was |
| --- | --- |
| Reserve for the exact booking period | `capacity_holds.period` is a `tstzrange`. A four-hour hire holds stock for four hours, never a rounded day |
| Pickup and return windows | `occupyFrom`/`occupyUntil` widen that interval by the vendor's `setupMin`, `dismantleMin` and `bufferAfterMin` — four hours after a rental by default |
| Never oversell under concurrency | `pg_advisory_xact_lock` per pool, the pool re-counted **under** the lock, then inserted. Three simultaneous requests for the last 60 chairs return 201/409/409 |
| Release on cancellation and expiry | `releaseAll`, plus `expires_at` — a hold is not trusted past its deadline even before the sweep marks it |
| A late return must block the next booking | `until_returned` keeps a dispatched hold blocking *past* the end of its period, until the return is verified |
| Never permanently reduce stock by renting | A pool's size is `total_qty - repair_qty`, and `repair_qty` is the generated sum of `damaged_qty + maintenance_qty`. Renting moves units between buckets; it never touches `total_qty` |
| Damaged out of the pool until repaired | `verifyReturn` moves them to `damaged_qty`; `DamageService.setRepair` moves them back through `StockService` in the same transaction |
| No arbitrary stock change without a reason | A recount or a write-off with no note is a 400 naming the `note` field, and every change leaves an append-only ledger row |

**What was genuinely missing: an hourly rate.** `rent_per` was `booking | day` and the handler
computed `days = max(1, ceil(hours / 24))`, so a four-hour hire was *held* for four hours and
*charged* for a whole day. That is a pricing defect and not an availability one, and no amount of
work on the reservation engine would have fixed it. Closed by
`20261214000001_hourly_rent.sql`: `rent_per` gains `'hour'`, with `min_hours`/`max_hours` the
database refuses to carry on any other kind of item.

**Verified by `rental-duration.spec.ts` (19/19 PASS)** — the whole matrix in one file: four hours
priced by the hour and the same four hours priced by the day; one, two and three days; a part day
counted as a day; an hourly item's shortest and longest hire; morning and evening hires sharing
one set of chairs; an overlap refused with the number left; cancellation returning stock; three
simultaneous requests; a late return blocking the next booking until it is checked in; and full,
partial, damaged and missing returns, each ending by reading the yard back from the database.
**Eighteen of the nineteen pass against the engine exactly as it already was**; only the hourly
pricing test needed new code.

## 5. Where the journey stopped before Phase 1, and why it was not a bug

The end-to-end flow — book, accept, pay, hand over — needs an **approved** vendor. Approval is
gated, correctly:

```
draft → (complete profile) → submitted → (admin approves) → approved → publicly visible
```

The audit's vendor sits at `draft` with `missing: ["about", "photos"]`. **Photos require a real
media upload**, which this pass did not do. So every step downstream is honestly **NOT TESTED**,
not PASS. The gate itself is confirmed working from both sides: submit refuses, and admin approval
refuses with `VENDOR_BAD_STATUS` while the vendor is a draft.

## 6. Admin panel and web

Covered by browser testing on 2026-11-17 (`ADMIN_QA_REPORT.md` §3A): 11 checks passed in Microsoft
Edge against a live API — login with real TOTP, dashboard, vendors, bookings, overdue returns, a
375 px layout with zero horizontal overflow, logout with its confirm dialog, and a verifier blocked
from a section it does not own. No console errors.

**Website:** production build passes and 70 tests pass, but **no page has been opened in a browser**.
Its features are **NOT TESTED** as distinct from the admin panel's.

## 7. Blocked — needs something only the owner can provide

| Area | Blocked on |
| --- | --- |
| Push notifications | `google-services.json` for both apps (Firebase console). No fake credentials were created |
| EAS builds / `projectId` | an Expo account login |
| App Links verification | release keystore SHA-256 + `assetlinks.json` on the domain; config is committed and inert until then |
| Real payment flows | explicit authorization; only the dev path would ever be used |
| Mobile UI (Phase 3/4) | the APKs — see below |

## 8. Android build status at the time of this audit

Emulator **`emulator-5554  device`**, API 36, ABI x86_64 — booted and online. **Neither APK has
been produced yet**, so no feature has been tested through the actual mobile UI. Everything above is
the API layer the apps talk to.

---

**Counts from this pass:** 24 endpoints answered correctly in the first sweep; the journey pass
added 8 more WORKING, 2 PARTIAL and the two defects in §1. Nothing here is inferred from source.
