# Phase D — Delivery, Dispatch & Pickup Management

**Date:** 2026-11-22 · **Scope:** the trip from the yard to the venue and back — when it leaves, who
is driving, what is on the lorry, and the customer's code at the gate.

| Area | Verdict |
| --- | --- |
| DATABASE | **PASS** — one migration; `delivery_runs`, a driver's login, two new inspection phases |
| BACKEND | **PASS** — 44/44 (`delivery.spec.ts`) |
| LIVE API | **PASS** — 44/44 against a running server, real OTP, real driver login, nothing stubbed |
| FRONTEND | **PASS** — 6 new screens + 2 panels, 26 Partner tests + 7 Customer tests, `tsc` exit 0 |
| SECURITY | **PASS** — a driver reaches their own stops and nothing else; a rival vendor gets 404 everywhere |
| REGRESSION | **PASS** — backend 523, Partner 192, Customer 181, all passing |

---

## 1. The audit first (STEP 1), and what it decided

Everything STEP 1 names already existed, and the point of reading it first was to find what did
**not** need building:

| Already there | So Phase D did not rebuild it |
| --- | --- |
| Booking model, rental lines, `fulfilment` | A run never moves stock itself — it calls the same `FulfilmentService` steps a vendor's by-hand dispatch calls |
| `handover_codes` | Already hashed, expiring, attempt-limited, single-use and server-verified. Reused as-is for the gate |
| `resources` (`kind = 'driver'`) | Already assignable and already held exclusively against double-booking |
| `notifications` | Already bilingual and transaction-safe |
| Customer address | On the event. **Copied** onto the run, never joined — see §2.1 |

What was genuinely missing is the thing between a confirmed booking and the yard: **when** the lorry
leaves, **where** it is going, **who** is driving, and a status fine-grained enough to tell a
customer "it has left" apart from "it is at your gate".

### 1.1 One decision worth stating: a run moves no stock

`delivery_runs` records a trip. `booking_lines` and `inventory_movements` record stock. A dispatch
performed from a driver's phone and a dispatch performed by a vendor on the item screen go through
**the same** `FulfilmentService.dispatch` — the same locks, the same movement rows, the same refusal
when the numbers do not add up.

That is why Phase C's invariant still holds after a lorry has been out, and the backend spec asserts
it (`stock.inconsistent()` → `[]`) after every scenario that moves anything.

## 2. What was built

### Database — `20261121000001_delivery_runs.sql`

`delivery_runs` (window, address, driver, vehicle, helpers, status, attempt, timestamps), plus
`resources.user_id` so a driver can be a person who logs in, and two more `booking_inspections`
phases. Reversible.

Four things are held by the **database** rather than by a check in the service:

```sql
-- One live delivery and one live pickup per booking. A second dispatch, a double assignment, two
-- vendors' screens both pressing "schedule" — all of them land on this index.
CREATE UNIQUE INDEX delivery_runs_one_live ON delivery_runs (booking_id, kind)
  WHERE status NOT IN ('failed', 'cancelled');
```

- `delivery_runs_failure_check` — "failed" and a reason are the same fact; neither can exist alone.
- `delivery_runs_assigned_check` — anything past `assigned` has a driver behind it.
- `delivery_runs_done_check` — `delivered` and `completed_at` agree.

Four partial indexes carry only rows that are still to be done (`delivery_runs_open_idx`,
`delivery_runs_driver_idx`), so a vendor's two hundred finished trips are not read to show today's
six.

### 2.1 The address is copied, not joined

```
The event's venue can be edited after the lorry is loaded, and the address the driver was given
must not change under them.
```

Tested: the customer moves the function to another venue; the run keeps the address it was planned
against. This is also why the schedule form's address box is **optional** — left empty the server
takes the venue, which is right far more often than anything retyped.

### Backend — `delivery.service.ts`, `delivery.controller.ts`

| Who | Routes |
| --- | --- |
| Vendor | `GET/POST /v1/partner/deliveries`, `/bookings/:id/deliveries`, `PATCH /deliveries/:id`, `POST /deliveries/:id/{driver,retry,dispatch,start,confirm,fail}`, `DELETE /deliveries/:id`, `GET/POST/DELETE /partner/drivers[/:id/login]` |
| Driver | `GET /v1/driver/me`, `/tasks`, `/tasks/:id`, `POST /tasks/:id/{dispatch,start,confirm,fail}` |
| Customer | `GET /v1/bookings/:id/deliveries` |

### Partner App — 6 new screens

| Screen | What it is |
| --- | --- |
| `deliveries/index.tsx` | the schedule: Today / Upcoming / Done, a late trip marked late |
| `deliveries/[id].tsx` | one trip, and the single button that moves it forward |
| `deliveries/new.tsx` | plan a trip, change one, or plan another go at one that failed |
| `drivers.tsx` | the roster, and giving a driver a login |
| `driver/index.tsx` | driver mode: this person's stops, soonest first |
| `driver/[id].tsx` | one stop: directions, what to load, and the code at the gate |

Plus `DeliveryPanel` on the vendor's booking screen and `DeliverySection` on the customer's.

## 3. The eight STEPs, one at a time

### STEP 2 — scheduling ✅

Booking, window, address, driver, **vehicle**, **helpers**, instructions, and update. The window is a
window, not an instant: *nobody can promise 4:05 pm across Prayagraj traffic, and a window is what
the customer is actually told.* At most a day long, at most 400 days ahead, must end after it starts
— checked on the phone at the keyboard and again on the server, which decides.

### STEP 3 — driver assignment ✅

A driver is a `resources` row; giving them `user_id` is what lets them open the app. **A login is
optional on purpose** — a tent house owner who drives their own lorry never has to make anyone an
account, and every trip still works with the vendor confirming.

Role-based access, and the part worth testing: a driver reaches **their own stops and nothing else**.
Every driver route resolves the run through the driver's own assignment, so there is no id to guess:
another driver's trip answers **404, the same as one that does not exist**. Taking a driver off a
trip closes it to them immediately.

What a driver is told is deliberately smaller than what a vendor sees — the address, a number to ring
at the gate, and the manifest. Not the customer's id, not what the booking is worth. A test asserts
the absence of each.

### STEP 4 — dispatch ✅

Booking, items, quantities, **photos**, timestamp, and who did it. Quantities are validated against
the booking and against the yard by the same `FulfilmentService.dispatch` a vendor uses; more than
was booked is refused, and the box refuses it first.

`dispatched_by` is recorded as whoever actually did it — a test asserts the **driver** is on the
record, not the vendor whose booking it is.

### STEP 5 — the workflow and the OTP ✅

```
SCHEDULED → ASSIGNED → DISPATCHED → OUT_FOR_DELIVERY → DELIVERED
```

The code is the existing `HandoverCodes`, which already satisfies every requirement listed:

| Required | How |
| --- | --- |
| Random, secure | `randomInt`, 6 digits |
| Booking-linked | hashed with `handover\|bookingId\|phase\|code` |
| Expiration | 30 minutes |
| Attempt limits | 5 wrong tries lock that code out |
| **Rate limiting** | see §4 — this is where Phase D found a real bug |
| One-time use | `used_at` set inside the step's own transaction |
| Server-side | only ever *accepted* by the server; never returned |
| Never exposed | a test asserts it is in no response but the customer's own, and the live run checks the customer's delivery payload for it |

### STEP 6 — pickup ✅

Scheduling, driver, status, actual time (`completed_at`), collected quantities, and both
confirmations. **A pickup has nothing to dispatch** — the items are already at the venue — so it goes
from `assigned` straight to setting off. The server refuses a dispatch on one with `RUN_KIND`; both
apps agree with it rather than offering a button that cannot work.

Returned + damaged + missing must equal what went out, or `RETURN_COUNT_MISMATCH`.

### STEP 7 — notifications ✅, and no duplicates

| Event | Told |
| --- | --- |
| Delivery / pickup scheduled | customer |
| Driver assigned | the driver, on their phone |
| Items dispatched | customer — by `FulfilmentService`, **not** by the run |
| Delivery completed | customer — likewise |
| Pickup completed | customer — likewise |
| Schedule changed | customer, **only when the window or address actually moved** |
| Failed | the vendor |

Duplicates are avoided by deciding once where each notice lives. `DeliveryService.dispatch` carries a
comment saying so: *"`FulfilmentService.dispatch` has already told the customer their items are on
the way; saying it twice from here is exactly the duplicate this phase was asked to avoid."*

### STEP 8 — all twelve scenarios ✅

| Asked for | Covered by |
| --- | --- |
| Driver assignment | an approved driver is put on a trip and held for the window |
| Unauthorized driver | unapproved papers, another vendor's driver, another driver's trip, a customer, a vendor, no token |
| Rescheduling | moves the trip, moves the driver's hold with it, tells the customer only if it matters |
| Invalid OTP | refused; **the goods stay undelivered** |
| Expired OTP | refused |
| Duplicate OTP | the same digits twice are refused; re-opening the code kills the old one |
| Partial delivery | recorded as partial, and the booking says what is short |
| Delivery failure | finished, says why, makes room for another try, stock stays *out* |
| Pickup failure | items stay at the venue, retry allowed |
| Duplicate dispatch | refused, and nothing deducted a second time |
| Booking cancellation | stops its planned delivery dead |
| Inventory consistency | `stock.inconsistent()` asserted after every scenario |

## 4. What this phase found, and fixed

### 4.1 The gate's rate limit belonged to an address, not to a driver

`POST /v1/driver/tasks/:id/confirm` carried `@Throttle({ default: { limit: 20 } })` with a comment
that said *"Rate-limited per driver"*. The default throttler keys on **IP**. The comment and the code
disagreed, and the code was wrong:

> A fleet behind one carrier NAT, or two drivers on the same lorry's hotspot, are one address. Keyed
> that way, the first driver to arrive spends the budget and the second is refused at a gate they are
> standing at — because of a delivery somebody else made.

Fixed with a named `gate` throttler whose tracker is the caller (`callerTracker`, hashed bearer
token, falling back to IP when there is none — which is what the logged-out OTP endpoints want). The
default throttler is untouched, so nothing else changed. **This was also why 2 of the 42 backend
tests were failing**; they now pass, and a test asserts the tracker directly.

### 4.2 A driver could dispatch but had no way to know what to load

`POST /tasks/:id/dispatch` needs line ids. Nothing in the driver's view carried them, so the route
worked only for a caller who already knew what to send — which a test does and a phone does not.

The driver's **stop** now carries a manifest: name, unit, booked quantity, dispatched quantity. Four
fields and no money. It is on the detail read only, not on the list of stops — one extra query when a
driver opens a stop, rather than one per row of a list they are scrolling.

### 4.3 A driver logging in was sent to "register your business"

A driver has no tent house of their own, so `GET /v1/partner/vendor` returns nothing and `routeFor`
sent them to vendor onboarding — a form they cannot complete. They now land on their stops. The check
runs **only** when there is no business, so a vendor never pays for the extra request.

### 4.4 Three boxes that quietly undid each other

The pickup count has three boxes per line. Each setter closed over the values from the render it was
created in, so typing into all three in a row had each one write the other two back as they were
before the first keystroke. Caught by the test that types 10 / 8 / 2 and expects them to add up.

## 5. Tests

### Backend — 44, all passing

Every scenario that moves anything ends by asserting the yard's five numbers still add up, read from
the database rather than from the API's own answer.

### Live API — 44/44, nothing stubbed

`apps/backend/scripts/verify-phase-d.sh`, against a real server on `:3100`, with a real OTP read from
the server's own log and a **real driver logging in with their own phone number**. The whole trip is
driven over HTTP: plan → assign → load → set off → gate → pickup → count back → verify.

```
== the driver's own list ==
  PASS  exactly this driver's trip (1)
  PASS  the manifest is on the stop (1)
  PASS  and carries no money ()
  PASS  nor the customer's id ()
  PASS  the list of stops carries no manifest ()
== the gate ==
  PASS  a wrong code is refused (400)
  PASS  the goods are still undelivered (out_for_delivery)
  PASS  handed over (delivered)
  PASS  the trip is closed to the driver afterwards (404)
== the yard afterwards (Phase C's five numbers, after a lorry has been out) ==
  PASS  nothing is back until the vendor verifies (20)
  PASS  100 total, 2 damaged, 98 available, 0 out (100/98/0/0/2)
  PASS  no item's numbers disagree (0)

RESULT: 44 passed, 0 failed
```

Two of the script's own expectations were wrong and were corrected rather than the server:
dispatching twice is **409** (the request is well formed; the trip is past that step), and a finished
trip answers **404** to the driver — the stronger answer, because the code is never even looked at.

Only two statements touch the database: approving a vendor and signing off a driver's licence. Both
are admin actions with no partner route, by design, and they are marked as such in the script.

### Partner App — 26 new, 192 total · Customer App — 7 new, 181 total

The ones worth keeping:

- The schedule asks the **server** for the day. A vendor with four hundred trips behind them must not
  download all of them to show today's six.
- A pickup's count will not send unless it adds up to what went out — the server refuses it anyway,
  but a driver standing at a gate should be told before they send it.
- Four digits are not a code: the confirmation goes without one and the record still saves.
- `CODE_INVALID` from the server is shown **as it came**, not replaced by a message of the screen's own.
- The customer's section carries no code and no money — asserted inside the section, since the
  booking screen around it legitimately has prices.

## 6. Regression

| Suite | Result |
| --- | --- |
| Backend (46 files) | **523 passed**, 2 skipped, 0 failed |
| Partner App | **192 passed** |
| Customer App | **181 passed** |
| `tsc --noEmit` | backend, partner, customer — all exit 0 |

Payment Phase 3, booking and handover are untouched: Phase D adds routes and a table and calls the
existing fulfilment steps. One shared file changed behaviour — `app.module.ts` gained a *second*,
narrower throttler; the default one is exactly as it was.

One test file needed a line: `i18n.test.ts`'s "Hindi is written in Devanagari" guard flagged
`delivery.between` (`"{{from}} – {{until}}"`). It is two interpolations and a dash — there is no Hindi
in it to write — so it joins the existing allowlist.

## 7. Not implemented / not tested

- **Not run on a device or emulator.** No APK exists for the Partner app, so no screen here has been
  touched by hand. Every frontend verdict is from component tests against the real API surface with
  the network mocked. This is the same gap Phases A–C carry.
- **The date and time are typed, not picked.** `2026-12-01` and `08:00` in three boxes. The API takes
  any ISO moment; the screen has no date picker yet.
- **A driver cannot photograph the gate.** The confirm endpoint accepts photos and the *dispatch*
  screen offers them; the gate screen does not. Damage evidence at handover is still the vendor's
  return flow.
- **A vendor who is also a driver has no link to driver mode.** Driver mode is reached by landing
  there at login, which only happens for someone with no business of their own. Someone who is both
  can only reach `/driver` by URL.
- **A token refresh resets the gate budget.** Accepted and documented in `caller-tracker.ts`: the
  hard stop on guessing is `handover_codes.attempts`, which locks a single code after five wrong
  tries no matter who is asking.
- **The customer cannot confirm a pickup from their own app.** They read out the code; the existing
  acknowledgement flow on the rental record is where their agreement is captured.
- **The OTP per-IP hourly cap had to be cleared** in the development database between live runs
  (`DELETE FROM otp_requests`). The guard fired correctly and was not weakened — the same note Phase
  C's report carries.

## 8. Files

| New | |
| --- | --- |
| `database/migrations/20261121000001_delivery_runs.sql` | 123 lines |
| `apps/backend/src/delivery/delivery.service.ts` | 784 |
| `apps/backend/src/delivery/delivery.controller.ts` | 330 |
| `apps/backend/src/common/caller-tracker.ts` | 27 |
| `apps/backend/test/delivery.spec.ts` | 770 |
| `apps/backend/scripts/verify-phase-d.sh` | 179 |
| `apps/partner/src/lib/delivery.ts` | 251 |
| `apps/partner/src/app/deliveries/{index,[id],new}.tsx` | 3 screens |
| `apps/partner/src/app/driver/{index,[id]}.tsx` | 2 screens |
| `apps/partner/src/app/drivers.tsx`, `components/DeliveryPanel.tsx` | |
| `apps/partner/src/__tests__/delivery.test.tsx` | 26 tests |
| `apps/customer/src/components/DeliverySection.tsx`, `src/test/delivery.test.tsx` | 7 tests |

| Changed | Why |
| --- | --- |
| `apps/backend/src/app.module.ts` | the `gate` throttler — a second, narrower one; the default is untouched |
| `apps/partner/src/lib/routing.ts`, `app/index.tsx` | a driver lands on their stops, not on vendor onboarding |
| `apps/partner/src/app/(tabs)/profile.tsx`, `components/BookingDetail.tsx` | the two ways in |
| `apps/customer/src/lib/api.ts`, `app/booking/[id].tsx` | the customer's tracking section |
| `packages/app-shared/src/types.ts` | `DeliveryRun`, `DriverTask`, `CustomerDelivery`, `VendorDriver`, `RunStatus`, `RunKind` |
| `packages/app-shared/src/i18n/*.json` | `delivery.*`, `drivers.*`, `driver.*` in English and Hindi |
| `apps/customer/src/i18n/i18n.test.ts` | one allowlist entry — see §6 |
