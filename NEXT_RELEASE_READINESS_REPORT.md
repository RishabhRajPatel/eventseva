# Next release readiness — pool limits, calendar locking, Android QA

**Date:** 2026-11-13
**Branch:** `backend-hardening`
**Follows:** `P0_PASS_2_REPORT.md` (pass 2: four defects, fixed and verified)

Three questions were put: what a vendor lowering `maxConcurrent` should do, whether the vendor
calendar's locking can be made intentional, and what it takes to put the two Android apps in front
of a tester. All three were taken up. Two defects were found along the way, both outside the thing
being asked about, and both reproduced before being fixed.

**Safety.** Isolated QA database only (`eventseva_test`, dropped and recreated from
`database/migrations` on every run). No production system was contacted and no production data was
read or written. `PAYMENT_PROVIDER=fake`; no real money moved. No Android build was run and nothing
was submitted to any store. No authorization check, isolation level or guard was weakened.

---

## 0. Read this first — two things that differed from the brief

> **Since written (2026-11-13):** all six decisions in §6 have been taken and §6 now records the
> answers rather than the questions. The work in this report is committed. §1.6 and §3.3 are closed;
> §3.4's `eas init` is the one item still blocked, and it needs the owner's Expo account.


**Pass 2 is committed.** Earlier in this same session the work in `P0_PASS_2_REPORT.md` was
explicitly approved for commit, and it is now `808a0e4` on `backend-hardening`. It has **not** been
pushed. The later instruction said not to commit; everything after that commit — every change in
this report — is **uncommitted working-tree state**. Say the word and `git reset --soft HEAD~1`
puts pass 2 back to uncommitted too.

**One business-policy change is already implemented.** The brief says not to implement a policy
change without approval. Approval was given in this session (asked as a four-way choice, answered
"refuse the save"), so §1's guard is written and tested. It is called out here rather than buried,
because the brief's wording suggests you may want it documented and not yet applied. Reverting it
is three deletions, listed in §1.5.

---

## 1. Task 1 — `maxConcurrent` product safety

### 1.1 Where it lives and who enforces it

| | |
| --- | --- |
| Set by | the vendor, `PATCH /v1/partner/engine-services/:id`, `rules.maxConcurrent` |
| Validated by | `rules.ts:130` — an integer 1–100 |
| Stored in | `services.rules` (JSONB) — **and optionally `services.plans[].rules`**, which wins |
| Read into a limit by | `effectiveRules()` = type defaults ← category template ← service rules ← plan rules |
| Enforced at | booking time only — `booking-types.ts:147` turns it into a pool need `service:<id>` with `total = maxConcurrent`, **only when the service names no `resource_id`** |
| Held against by | `holdPool` (`reservations.ts`), under `pg_advisory_xact_lock(hashtext('service:<id>'))` |
| Also read by | `catalog.service.ts:640` — the vendor's day view, to draw busy times |

So it is a limit checked when a booking is taken and never again.

### 1.2 The four questions, answered against the code as it was

**What happens when existing bookings exceed a newly lowered limit?** Nothing happened. The save
succeeded. Existing `capacity_holds` rows were untouched, and `holdPool` only ever compares a *new*
booking against the *current* number, so the vendor was quietly left committed to more than they
now claim to have, for as long as those bookings last. The only trace was the rules diff
`recordConfigChange` writes to `service_config_history` — a record that it happened, not a warning
that it mattered.

**Can confirmed bookings become invalid?** Not as rows: nothing cancels, reprices or releases them,
and their holds stand. What stops being true is the vendor's ability to deliver — three confirmed
evenings against one team. One visible side effect: the vendor day view computes
`fullTimes(holds, teams)` with the *new* `teams`, so a day already over-committed draws as solidly
busy. Cosmetic, but it misreports the vendor's own calendar back to them.

**Are active holds included?** They were not counted at all, because nothing counted anything. They
are now: `peakUsed` counts `status = 'active'` **and** `status = 'hold' AND expires_at > now()`, so
a customer part-way through checkout is counted. That is deliberate — skipping unexpired holds
would leave exactly the window a concurrent checkout slips through.

**Can concurrent updates bypass the limit?** Two different questions, two different answers.

- *Update versus update* was always safe: `updateService` takes `services … FOR UPDATE`
  (`catalog.service.ts:251`), so two saves for one service serialise.
- *Update versus booking* was wide open, and needed no particular timing: a booking priced against
  `maxConcurrent = 3`, the vendor saving `1` while it was in flight, and the booking then taking
  the third place. Nothing connected the two code paths at all.

### 1.3 Recommended product rule (and what was approved)

**A vendor may not promise less than they have already promised.** Refuse the save with 409
`LIMIT_COMMITTED`, naming the committed count, exactly as cutting committed stock
(`STOCK_COMMITTED`) and standing down a booked person (`RESOURCE_BOOKED`) already do. Lowering to
*exactly* what is committed is allowed; below it is not.

This was the recommendation and it is what was chosen. It is the only option that keeps one rule
across the product: every other "you have already promised this" case in EventSeva refuses, and a
vendor who meets all three gets three different behaviours otherwise.

### 1.4 What was implemented

`EngineCatalogService.assertLimitsStillCover`, called from `updateService` when `rules` change:

- lowering `maxConcurrent` (only when the service names no resource) → checks pool `service:<id>`;
- lowering `capacity` on a per-guest service → checks every `guests:<id>:<day>` pool that still has
  live holds, one per day;
- lowering `capacity` on a staffing service → checked **only when the vendor has listed nobody**,
  because with people on the books the head-count is the real limit and refusing on `capacity`
  would turn away an honest save;
- each check takes that pool's advisory lock before counting, which is the same lock `holdPool`
  takes, so a booking can no longer land between the count and the update.

Tests: `apps/backend/test/p0-pool-size.spec.ts` — teams cut under two live bookings (409, then 200
when lowered to exactly 2), guest capacity cut under a 400-guest booking (409, then 200 at 400).

### 1.5 To revert this policy change

Delete the `assertLimitsStillCover` method, its one call in `updateService`, and the two
`it(...)` blocks under "the other half of §6 risk 1" in `p0-pool-size.spec.ts`. Nothing else
depends on it.

### 1.6 A gap this did not close — now decided and closed

`maxConcurrent` and `capacity` can also be set **per rate plan** (`plans[].rules`; `checkPlans`
accepts every `VENDOR_RULE_KEYS` key), and plan rules override service rules. A plan edit arrives
as `body.plans`, not `body.rules`, so **lowering a plan's `maxConcurrent` still bypasses the new
guard entirely.**

It was left alone because closing it means answering a prior question: all plans of one service
share the single pool `service:<serviceId>`, so if plan A allows 3 teams and plan B allows 1, two
bookings on different plans already contend for one pool with two different totals. That is
incoherent before any concurrency is involved, and guarding it without deciding what a per-plan
limit *means* would just freeze the incoherence in place.

**Decided: a pool size is a property of the service, and a plan may not carry one.** The two
numbers describe the vendor's business — how many teams they can field, how many guests they can
feed in a day — and a rate plan is a commercial wrapper around that same business. Giving each plan
its own figure answers the wrong question; the pool only ever asks how many teams exist.

The alternatives were weighed and rejected. A pool per plan (`service:<id>:plan:<p>`) would let
3 + 1 add up to four teams the vendor does not have — the oversell this whole pass is about.
A per-plan *sub-cap* within the service pool ("premium may take at most 1 of my 3 teams") is
coherent and might be worth having one day, but it is a feature nobody asked for, and it would need
nested pools; it does not belong in the fix for a bypass.

**Implemented** in two places, which cover different halves and are both load-bearing:

- `checkPlans` (`service-config.ts`) refuses the save: 400 on `plans.N.rules.maxConcurrent` /
  `.capacity`, pointing the vendor at the service. A plan's other rules are untouched.
- `withPlanRules` (`rules.ts`, new) is now the one place a plan's rules are merged over its
  service's — `engine.service.ts` at booking time, and both of `catalog.service.ts`'s day views —
  and it drops the two keys. A validation rule does not reach rows already in the table, so a plan
  saved before this check cannot spend a limit it does not own either.

Tests: two more in `p0-pool-size.spec.ts`. **Non-vacuity:** commenting out the one `delete` line in
`withPlanRules` turns the second test's expected 409 into a **201** — a second booking on a plan
claiming `maxConcurrent: 5` against a service that allows 1 — and leaves the first test green.

`plans[].rules` has no editor in either partner front end (`planForms` / `planPayload` in
`packages/app-shared/src/service-config-form.ts` carry only id, name and pricing), so this was an
API-only bypass and no app change was needed.

---

## 2. Task 2 — vendor calendar locking

### 2.1 The claim that turned out to be wrong

`P0_PASS_2_REPORT.md` §6 risk 2 recorded this as closed, "incidental rather than intentional": the
booking's `INSERT INTO bookings` takes `FOR KEY SHARE` on the parent `vendors` row for its foreign
key, and `BookingsService.block()` takes that row `FOR UPDATE`, so the two conflict.

They do conflict. But the FK lock is taken **at the INSERT — several statements after
`checkVendorCalendar` has already read `availability`**. That orders the two transactions; it does
not make the earlier read valid. Of the two orderings only one was ever safe:

| | What happens | |
| --- | --- | --- |
| Booking locks first | The block waits, then `assertSlotFree` sees the booking's crew reservation and refuses it | safe |
| **Block locks first** | The booking parks on `INSERT INTO bookings`, the block commits, the insert then goes through on the calendar it read *before* | **the hole** |

**Reproduced, deterministically.** With the block holding the vendor row, `pg_stat_activity` shows
the booking `active`, `wait_event_type = 'Lock'`, `wait_event = 'transactionid'`, on
`INSERT INTO bookings`, and `pg_locks` shows one ungranted `ShareLock`. Releasing the block then
yields **HTTP 201** — a confirmed booking on an evening the vendor has just blocked.

### 2.2 Two things that made this hard to see

Both are recorded because each one produced a test that passed while proving nothing.

**The crew row hides it on a vendor's first booking.** `EngineService.crewOf` creates the vendor's
crew resource on demand, and that INSERT takes FOR KEY SHARE on `vendors` *before* the calendar is
read. So a freshly created vendor is serialised against `block()` by accident and the window never
opens. The race only exists from a vendor's **second** booking onwards. A test that sets up a new
vendor each time — which is the natural way to write it — cannot see this bug.

**A supertest request does not send until it is awaited.** `const r = api.post(...)` builds the
request; `.then()` is what dispatches it. Holding the object and awaiting it after the block
committed made the whole "race" strictly sequential: the booking read a calendar that already had
the block in it and correctly refused, and the test went green having raced nothing. It was caught
only by asking Postgres who was waiting and getting back "nobody". The test now asserts a lock
waiter exists before it releases the block, so it fails loudly rather than passing vacuously if
this ever stops being a real race.

### 2.3 The explicit strategy

`checkVendorCalendar` now takes the vendor row **`FOR KEY SHARE` before reading `availability`**.

Why that mode, and why it is safe:

- **It conflicts with `block()`'s `FOR UPDATE`** — which is the entire point — **and with nothing
  else.** Two customers booking the same vendor still proceed side by side. `FOR UPDATE` would have
  put every booking for one vendor in a queue, which is a throughput change nobody asked for.
- **It introduces no new lock into the transaction.** This is the same lock the booking already
  takes at its INSERT; only the moment of acquiring it moves earlier. The set of locks held at
  commit is unchanged, so no new edge appears in the wait-for graph against anything.
- **Lock ordering stays consistent.** Relative to the pool advisory locks taken later this gives
  vendor-then-pool, which is the order `EngineCatalogService` (`vendor(…, true)` → `lockPool`) and
  `InventoryService` already use. `BookingsService.request` takes the vendor row first for the same
  reason, so the engine path now matches the day-slot path instead of differing from it.

### 2.4 Verification

`apps/backend/test/p0-vendor-calendar.spec.ts`, four tests:

| Test | Result |
| --- | --- |
| Block wins the vendor row first (deterministic, crew pre-warmed, lock waiter asserted) | booking refused 409 `NOT_AVAILABLE`, no booking on the blocked day |
| Booking wins first | block refused 409, booking stands |
| Block on a day nobody booked | 204 — so the first two cannot be "safe" by refusing everything |
| Both orders, 6 rounds, stagger walked across the window | no 5xx, never both, `pg_stat_database.deadlocks` unchanged |

**Non-vacuity.** Reverting just the `FOR KEY SHARE` line flips the first test back to **201** and
leaves the other three green — so that one line is doing the work, and the other three are not
covering for it.

---

## 3. Task 3 — Android QA readiness

Nothing was built. This is a reading of the configuration.

### 3.1 Build commands

Both apps are Expo (SDK 58) with Continuous Native Generation and EAS profiles already defined.

| Purpose | Command (from `apps/customer` or `apps/partner`) |
| --- | --- |
| Dev client on an emulator/device | `npx expo run:android` (generates `android/` if absent) |
| Cloud dev build (installable APK) | `npx eas-cli@latest build --profile development --platform android` |
| QA build against staging (APK) | `… build --profile preview --platform android` |
| Store build (AAB) | `… build --profile production --platform android` |
| Metro for a dev client | `EXPO_NO_TELEMETRY=1 npx expo start --dev-client` |

`apps/customer/android/` exists locally and is **gitignored** — a prebuild artifact, correctly not
tracked. `apps/partner/` has none, so its first local run regenerates one. Neither should be edited
by hand (`AGENTS.md`).

### 3.2 Environment variables

Only three, all baked in at build time by `eas.json`:

| Variable | development | preview | production |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_API_URL` | `http://10.0.2.2:3000` | `https://staging-api.eventseva.in` | `https://api.eventseva.in` |
| `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` | `keidpig5` | same | same |
| `EXPO_PUBLIC_PAYMENTS` | customer `dev` · **partner unset** | customer `dev` · **partner unset** | `razorpay` · partner unset |

`10.0.2.2` is the Android emulator's route to the host, so a development build expects the API on
the host's port 3000. `app.config.js` in both apps refuses a non-`https://` `EXPO_PUBLIC_API_URL`
for `preview` and `production`, which is a good guard and already in place.

### 3.3 Blocker — partner QA builds would use live Razorpay

`choosePaymentPath` (`apps/partner/src/lib/payments.ts:19`) is
`mode === 'dev' || !hasNativeCheckout ? 'dev' : 'razorpay'`. The customer app pins
`EXPO_PUBLIC_PAYMENTS=dev` in both the `development` and `preview` profiles. **`apps/partner/eas.json`
sets it in none of them.** `react-native-razorpay` is a dependency of the partner app and will be
present in any dev-client or preview build, so `hasNativeCheckout` is true and the path chosen is
`razorpay` — a real checkout, for featured-listing purchases, from a build pointed at staging.

It is a two-line fix (add `"EXPO_PUBLIC_PAYMENTS": "dev"` to the partner `development` and
`preview` envs), and it is the one item here that collides directly with "no real payments" during
QA.

**Fixed on 2026-11-13**, once approved — see §6, decision 4. All three partner profiles now name the
variable: `dev` for `development` and `preview`, `razorpay` for `production`.

### 3.4 Missing credentials and services

| Item | State | Effect |
| --- | --- | --- |
| `extra.eas.projectId` / `owner` | **absent from both `app.json`s** | `eas build` cannot run until `eas init` links each app; `appVersionSource: "remote"` also needs the project to exist |
| `google-services.json` | **absent from both apps** | `app.config.js` omits `googleServicesFile` when the file is missing, so builds succeed **without push**. Any push-notification scenario is untestable until it is downloaded from the Firebase console |
| Android signing keystore | not in the repo (correct) | EAS generates and stores it on first `build --profile production`; the production build is the moment that decision gets made |
| Play Console service account | not referenced | `eas submit` needs it; `submit.production` is already set to `internal` / `draft` |

### 3.5 Emulator and device prerequisites

- Android Studio with an API 34+ AVD, or a device with USB debugging.
- A development build (not Expo Go) — `react-native-razorpay`, `expo-secure-store`,
  `expo-notifications` and `expo-video` all have native code.
- `EXPO_NO_TELEMETRY=1` for Expo CLI on this machine, or `expo start` dies with `EPERM` writing
  `~/.expo/state.json`.
- Backend reachable: for `development`, the API on the host's `:3000` and the Docker database
  (`docker start eventseva-db`) up.
- Push testing additionally needs a real device or a Play-Services emulator image, plus 3.4's
  Firebase file.

### 3.6 Critical device test scenarios

Ordered by what would hurt most if it broke, and chosen to cover what the automated suites cannot.

1. **OTP login on a real SIM** — delivery, autofill, the resend timer, and the per-IP limit.
2. **Book → pay → confirm, end to end**, customer app, against staging with `PAYMENTS=dev`.
3. **The retry that pass 2 was about:** background the app mid-payment, kill it, reopen, retry.
   Exactly one booking must exist. This is the runtime half of the idempotency guard — the new
   guards in both apps are static checks on the source, not proof the app behaves.
4. **Cash booking** and the vendor's cash-collection flow (partner).
5. **Vendor accept / reject** with the customer app open, to see the push arrive (needs 3.4).
6. **Rental with a licence photo** — `expo-image-picker` permissions, upload, signed URL.
7. **Offline and flaky network** — aeroplane mode mid-booking, then reconnect.
8. **Hindi throughout**, including Devanagari fonts and date formatting.
9. **Permission refusal paths** — deny location, deny photos; the app must stay usable.
10. **Deep link / cold start** into a booking (`scheme: eventseva`).

---

## 4. Defects found while doing the above

Both were outside the thing being asked about, both reproduced before being fixed, and both are
verified by reverting the fix and watching the original failure return.

| | Defect | Severity | Verified by revert |
| --- | --- | --- | --- |
| BUG-5 | A worker already committed to a shift can be deleted out from under the booking | High | ✅ delete → 204, stand down → 200 |
| BUG-6 | A vendor's block lands mid-booking and the day ends up blocked *and* booked | High | ✅ HTTP 201 on a blocked day |

### BUG-5 — pooled people are invisible to the guard meant to protect them

`§6 risk 1` framed the staff and driver pools as a race. They are not only a race. Their total is
`count(*) FROM resources WHERE status = 'active' AND verification IN ('approved','not_required')` —
a count of real people, the same shape as rental stock. The guard on the other side,
`assertNoBookingsAhead`, counts rows in **`reservations` for that resource id**, and a pooled
booking never writes one: it holds a place in `capacity_holds` under `staff:<kind>:<vendor>`, tied
to nobody in particular. So the guard looked straight past the booking.

Three waiters on the books, three booked for Saturday, and on Friday the vendor could delete one —
`DELETE /v1/partner/resources/:id` → **204**, `PATCH … {status:'inactive'}` → **200**. No race, no
timing, no concurrency.

**Fixed** in two places, which the revert runs show are both load-bearing and cover different
halves:

- `assertPoolStillCovered` (new) asks the question the pool cares about — once this person is gone,
  do the people left still cover the peak the pool has promised? — under the pool's own lock. This
  catches *book first, then stand down*.
- `poolTotal` re-reads the head-count under the pool lock, via a new explicit `Recount` on the
  pool need. This catches *stand down first, then book*.

Reverting the first fails all three failing tests; reverting the second fails only the concurrent
one. Neither covers for the other.

**`Recount` is also a tidy-up of BUG-2's fix.** That one decided whether to re-read by looking at
the spelling of the pool key (`item:`). The key does not carry enough: a `staff:…` pool falls back
to `rules.capacity` when the vendor has listed nobody, and that number must not be re-read as a
head-count. The need now states how its total was counted, and pools with no `recount` — the policy
limits of §1 — keep what they were priced with, on purpose.

### BUG-6 — the vendor calendar

§2 above, in full.

### An admin case, surfaced and deliberately not blocked

A verifier rejecting or suspending a driver (`verifyResource`) drops that driver out of the pool
with **no guard at all**, leaving trips booked against people the vendor no longer has. A licence
decision is exactly when you want the driver off the road, so it is not blocked — but it no longer
happens silently: when the decision leaves the pool short, the vendor is notified
(`driver_pool_short`) with the trip and driver counts, and `holdPool`'s re-read already stops new
bookings being priced against the stale count. **This half was chosen on a recommendation, after
the question came back selecting three contradictory options; say so if you wanted it refused
outright instead.**

---

## 5. Verification

| Check | Result |
| --- | --- |
| `apps/backend` full suite (`jest --runInBand`) | **390 passed, 2 skipped, 0 failed** across 38 suites — up from pass 2's 380 / 36, which is the 10 new tests and no regressions |
| `apps/backend` typecheck (`tsc --noEmit`) | clean |
| `apps/backend` `p0-pool-size.spec.ts` (new) | 6 passed |
| `apps/backend` `p0-vendor-calendar.spec.ts` (new) | 4 passed |
| `apps/web` tests / lint + typecheck | 70 passed, 0 failed / clean |
| `apps/customer` tests / lint | 146 passed across 26 suites / clean **after a fix — see below** |
| `packages/app-shared` tests + lint | 37 passed, 0 failed / clean |

### 5.1 Re-verification — 2026-11-17

The table above is left as it was written on 2026-11-13. This is a fresh, complete sweep run after
the vendor-analytics work and the admin authorization fix landed in the working tree. **Every row
is a command that ran to completion and exited 0** — nothing here is inferred from an earlier run.

| Check | Command | Result |
| --- | --- | --- |
| backend full suite | `jest --runInBand` | **411 passed, 2 skipped, 0 failed** — 40 of 41 suites, 618.4 s |
| backend typecheck | `tsc --noEmit -p tsconfig.json` | clean |
| customer tests | `jest` | **146 passed**, 26 suites, 0 failed |
| customer typecheck | `tsc --noEmit` | clean |
| partner tests | `jest` | **151 passed**, 26 suites, 0 failed |
| partner typecheck | `tsc --noEmit` | clean |
| admin tests | `node --test` | **82 passed**, 0 failed, 0 skipped |
| web tests | `node --test` | **70 passed**, 0 failed, 0 skipped |
| web lint + typecheck + ESLint | `next typegen && tsc --noEmit && eslint` | clean |
| app-shared tests | `node --test` | **37 passed**, 0 failed, 0 skipped |
| app-shared typecheck | `tsc --noEmit` | clean |
| web production build | `next build` | **succeeds** — 32 static pages |
| admin production build | `next build` | **succeeds** — 31 static pages |
| i18n parity, customer | key diff en ⇄ hi | 1120 ⇄ 1120, 0 missing, 0 extra |
| i18n parity, partner | key diff en ⇄ hi | 1461 ⇄ 1461, 0 missing, 0 extra |

Backend is up from 390/38 to **411/40**: the two new suites are `analytics.spec.ts` (vendor
analytics) and `admin-roles.spec.ts` (§1.6's admin gap, now closed server-side). No previously
passing test changed its result.

**Three things this sweep turned up that the counts alone do not show:**

1. **Both `next build` runs stop once with `SecurityFatalError`** — *"Your version of Next.js is
   affected by a known security vulnerability. We strongly recommend you upgrade Next.js."* It is a
   one-shot nudge per invocation, with a fresh id each time, and the identical retry builds
   cleanly; the ✓ above comes from those retries. **Not a build failure, but the recommendation
   stands and nothing has been upgraded.** A framework bump across `apps/web` and `apps/admin` is a
   decision, not a QA-phase edit — see decisions.
2. **The 2 skipped backend tests are `db-docs.spec.ts`**, which self-skips when `pg_dump` is absent
   from the PATH — true here, where Postgres exists only as a container. Forced to run with
   `PG_DUMP="docker exec -i eventseva-db pg_dump"` it *fails*, and the cause is not drift:
   `core.autocrlf=true` leaves `database/schema.sql` and `tables.md` on disk with CRLF while
   `pg_dump` emits LF. Compared with line endings normalised the two are identical (152,066 chars
   on disk vs 147,771 built — exactly the CRLF count), so the committed docs **are** in step with
   the migrations, `vendor_views` included. The spec is only runnable on an LF checkout.
3. **The first backend run died in `globalSetup`** with `the database system is starting up` —
   infrastructure, not product: no test executed and no assertion ran. The identical command passed
   once `pg_isready` reported the socket accepting connections. Afterwards `pg_stat_activity` showed
   **zero connections to `eventseva_test`**, no `Jest did not exit` and no open-handle warning, so
   the pools closed cleanly.

### 5.2 A defect no test could see, and the mechanism that closes it — 2026-11-17

Driving the admin panel in a real browser (Edge via Playwright, against a live API and database)
turned up something every suite in this repository was structurally unable to catch:
**`GET /v1/admin/overdue-returns` answered 200 to a verifier**, who must get 403.

The guard was in the source. Its tests were green. The *running server* did not have it:
`apps/backend/dist/` was compiled on **2026-11-09**, the guard landed on **2026-11-13**, and
`node dist/main.js` was serving four-day-old code. `verifier → /bookings` still returned 403,
because that guard predates the build — which is what identified the cause rather than a regression.
Jest compiles from source, so the suite was testing code the server was not running.

**Production was never exposed** — the Dockerfile builds inside the image and `dist/` is gitignored,
so containers and CI always compile from source. The exposure is the local `node dist/main.js` path.

Six mechanisms now close it (detailed in `ADMIN_QA_REPORT.md` §3A.2): a freshness check
(`scripts/check-dist.ts`), a `prestart` hook so **the server refuses to boot on stale output**, the
container start routed through `pnpm start`, a CI build + `check:dist` before the suite, guards
asserted off the **compiled** classes via their real Nest metadata key, and a regression test
reproducing the four-day-stale scenario.

Verified by execution: `test/dist-build.spec.ts` **7 passed**; `check:dist` exits 1 and `pnpm start`
aborts with `ELIFECYCLE` when a source file is touched; and after a rebuild the live API returns
**verifier → 403** on `/overdue-returns`, 403 on `/bookings`, 200 on `/media`, anonymous → 401.

**A check pass 2's table was missing.** It ran the mobile app's tests but not its typecheck, and
pass 2's own new `apps/customer/src/lib/idempotency-guard.test.ts` broke the latter: it imported
`node:fs`/`node:path` and used `__dirname`, none of which exist for that app (`"types": ["jest"]`,
no `@types/node`). `npm run lint` there exited 2 while `npx jest` was green. The guard now reaches
for the built-ins the way `src/i18n/i18n.test.ts` already does. Fixed, and `P0_PASS_2_REPORT.md`
§7 has been corrected to say so.

---

## 6. Decisions — taken on 2026-11-13

All six were put to the owner and answered "settle them first". Five are settled below; the sixth
cannot be done without their Expo account.

| | Decision | Answer | What changed |
| --- | --- | --- | --- |
| 1 | §1's `LIMIT_COMMITTED` guard | **Kept** | nothing — it was already approved in-session |
| 2 | Per-plan `maxConcurrent` / `capacity` (§1.6) | **A pool size belongs to the service; a plan may not carry one** | `checkPlans` refuses the save, `withPlanRules` drops it at booking time, 2 tests |
| 3 | The admin suspend case (§4) | **Confirmed as notify-don't-block** | nothing — a licence decision should take the driver off the road |
| 4 | Partner QA payments (§3.3) | **Pinned** | `apps/partner/eas.json`: `EXPO_PUBLIC_PAYMENTS` = `dev` for development and preview, `razorpay` for production |
| 5 | `eas init` for both apps (§3.4) | **Still blocked** | needs the owner's Expo account; nothing can be built until then |
| 6 | Whether to commit | **Commit** | this branch, not pushed |

**Why 3 was confirmed rather than changed.** The contradiction the earlier question came back with
was between stopping the trips and stopping the driver. They are not the same choice: a verifier
rejecting a licence is exactly the moment that person should not be driving, so blocking the
decision to protect the booking protects the wrong thing. The vendor being notified
(`driver_pool_short`) with the trip and driver counts, plus `holdPool`'s re-read refusing new
bookings against the stale count, leaves the trips visible and the road safe.

**Why 4 also pins production.** The report only called for `development` and `preview`. Production
was left implicit — `choosePaymentPath` falls through to `razorpay` when the variable is unset — and
an unset variable reads as an omission rather than a decision, which is how `preview` came to use
live Razorpay in the first place. Setting all three changes no behaviour and makes the two `dev`
pins obviously deliberate.

---

## 7. Remaining blockers and untested areas

**Blockers to a QA build:** no EAS project linkage; no `google-services.json`, so no push; partner
payments unpinned (§3.3).

**Not tested, stated as coverage rather than judgement:**

- **No Android build was run at all.** §3 is a reading of configuration files, not a build log. The
  first real build will surface things no amount of reading can.
- **The apps' booking flows end to end on a device.** The idempotency guards in both clients are
  static checks over the source; nothing here exercises an actual retry on an actual phone.
- **Sustained load and multi-server behaviour** — unchanged from pass 2 §6, still untested. The new
  `FOR KEY SHARE` is a per-vendor serialisation point against `block()` only, but it has been
  measured for correctness, not for throughput.
- **Per-plan limits** (§1.6) have no coverage, because the behaviour is undecided.
- **Payouts and commission dues under concurrency** — unchanged from pass 2, still untested.

**Nothing was pushed. No production data was read or written. No real money moved. No Android
build was produced.**
