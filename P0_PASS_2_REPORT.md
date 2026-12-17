# P0 Pass 2 — production-readiness audit

**Dates:** 2026-11-11 (pass 2 part A), 2026-11-12 (part B: verification, stress, consistency)
**Branch:** `backend-hardening` — **nothing committed or pushed**
**Scope:** booking availability concurrency, rental inventory concurrency, booking hold expiry and
release, payment-to-booking consistency.

Pass 1 (`test/concurrency.spec.ts`, four tests) covered the slot-accept race, a double tap on
accept, a duplicate payment webhook, and payment-versus-expiry. Pass 2 goes after the same four
areas at higher concurrency, against the booking engine and rental inventory rather than only
day-slot bookings, with the vendor and an admin changing things underneath a checkout in flight —
and then asks the database whether anything inconsistent survived.

**Four defects found, fixed, and verified by reverting each fix and reproducing the original
failure.** Three were in the API, one in the website. All four are now covered by tests that fail
against the unfixed code.

| | Defect | Severity | Verified by revert |
| --- | --- | --- | --- |
| BUG-1 | A burst of bookings deadlocks the connection pool; every one answers 500 | Critical | ✅ 16/16 × HTTP 500 |
| BUG-2 | A vendor cutting stock mid-booking oversells the item | High | ✅ 20 held against 5 owned |
| BUG-3 | "Pay together" during a capture deadlocks in PostgreSQL | High | ✅ 3 × 500, 3 deadlocks |
| BUG-4 | The website's rental form mints a new idempotency key per attempt | Medium | ✅ guard names the file |

---

## 1. Method

Tests are end-to-end over a real HTTP server and a real PostgreSQL 16, matching how the rest of this
suite works.

- **Isolated QA data only.** `test/global-setup.ts` drops and recreates `eventseva_test` from
  `database/migrations` on every run. The development database (`eventseva`) is never written to.
  **No production system was contacted and no production data was read or written.**
- **Real parallel API requests.** Races are driven by concurrent `supertest` calls over real TCP to
  the running Nest application, not by calling services in-process. The client-timeout scenarios use
  `fetch` with an `AbortController` against a real listening socket, so the hang-up is a real one.
  Where a race also had to be observed from the service layer (the sweep timer, the reconcile job),
  the service is resolved from the live application container and run against the same database.
- **No real payments.** `PAYMENT_PROVIDER=fake` (`test/env.ts`). Webhook deliveries are signed with
  the fake gateway's secret and go through the real `/v1/payments/webhook` controller, including
  signature verification and `webhook_events` de-duplication. **No real money moved.**
- **Assertions are on database state.** A race that answers 201 twice and leaves one row is a
  different bug from one that leaves two rows, and only the second oversells.
- **No business rule was changed to make a test pass.** Five failures in this round turned out to be
  the tests' own fault — two wrong assertions, one wrong invariant, and two cases of a new test
  leaking state into the shared database and process. All five are written up in §5 rather than
  quietly corrected, because "the test failed, so I changed the test" is how a real defect gets
  buried.
- **Transaction isolation and authorization untouched.** No isolation level was changed, no guard
  removed, no `FOR UPDATE` dropped except where replacing it with a stricter ordering (BUG-3).

### Files

| File | Tests | Covers |
| --- | --- | --- |
| `apps/backend/test/p0-pass2.spec.ts` | 36 | the seven race categories, one at a time |
| `apps/backend/test/p0-pool-deadlock.spec.ts` | 2 | BUG-1 at a deliberately narrow `DB_POOL_MAX` |
| `apps/backend/test/p0-pass2-stress.spec.ts` | 12 | B1–B7 under load, consistency after each |
| `apps/backend/test/p0-invariants.ts` | 14 invariants | the shared consistency and connection probes |
| `apps/web/src/lib/idempotency-guard.test.ts` | 2 | BUG-4, website |
| `apps/customer/src/lib/idempotency-guard.test.ts` | 2 | BUG-4's shape, mobile app |

### Reproducing

```bash
cd apps/backend
TEST_ADMIN_DATABASE_URL='postgres://eventseva:eventseva@localhost:5432/postgres' \
  npx jest --runInBand test/p0-pass2.spec.ts test/p0-pass2-stress.spec.ts test/p0-pool-deadlock.spec.ts
cd ../web && npm test        # includes the website's idempotency guard
cd ../customer && npx jest   # includes the mobile app's
```

---

## 2. The four defects

### BUG-1 — a burst of bookings deadlocks the connection pool; every one answers 500

**Severity: critical.** Not a lost booking but a lost *checkout window*: every customer booking at
that moment sees "Something went wrong", for ten seconds, with no partial state to recover.

**What happens.** Every booking prices itself inside one transaction, and while pricing it reads the
platform settings (advance and commission percentages). On a cache miss that read went to the
connection pool — asking for a **second** connection while the first is still held by the
transaction that is asking. Once as many bookings are in flight as the pool is wide (`DB_POOL_MAX`,
default **10**), every connection is held by a transaction waiting for a connection nobody can
release. Nothing recovers it: each request waits out `connectionTimeoutMillis` (10 s) and 500s.

The cache is what hid it, and also why it is not an edge case: it goes cold **every 30 seconds**
(`SETTINGS_TTL_MS`), on every settings save (`invalidate()`), and on every deploy. The single-flight
guard in `get()` makes it strictly worse — all ten transactions wait on *one* query that can never
get a connection.

**Root cause.** `SettingsService.get()` used the pool and was called from four always-in-transaction
sites: `EngineService.price()` (every engine quote and booking), `BookingsService.request()` (every
day-slot booking), `BookingsService.settleOnAccept()` (every acceptance), and
`CashService.assertVendorMayTakeCash()` (every cash booking).

**Fix.** `SettingsService.inTx(q: Queryable)` — same cache, but a miss reads through the caller's own
client. A hit costs nothing; a miss costs one extra round trip on a connection already held. Nothing
there writes, so it is safe inside someone else's transaction and unaffected by a later rollback.
The generation guard from `read()` is kept, so an admin's save still beats an in-flight read.

**Before / after.**

| | Unfixed | Fixed |
| --- | --- | --- |
| `p0-pool-deadlock`, 6 bookings, pool 4, cold cache | 6 × HTTP 500 (11.3 s) | 6 × 201 (2.4 s) |
| `B1`, 16 bookings, **pool 10** (the default), cold cache | 16 × HTTP 500 (11.7 s) | 16 × 201 (2.2 s) |
| `B1b`, 3 × 12 bookings, cache emptied between rounds | — | 36 × 201 |
| Pool width sweep on the same test | `DB_POOL_MAX=10` → fail · `=30` → pass | n/a |

---

### BUG-2 — a vendor cutting stock mid-booking oversells the item

**Severity: high.** The vendor is committed to delivering goods they no longer have, and
`InventoryService.update`'s own guarantee — "stock cannot drop below what bookings hold" — is
silently defeated.

**What happens.** `holdPool` compared against `need.total`, computed while *pricing* — several
statements before the transaction took the pool's advisory lock. For rental stock that is
`total_qty - repair_qty` of a row the vendor can edit, and the window is not small: pricing, licence
checks, the calendar check, the day limit, the `bookings` insert and the `booking_lines` inserts all
happen in between. `InventoryService.update` guards a cut by counting the holds that exist when *it*
runs (`STOCK_COMMITTED`), so the two read on either side of each other's writes and both succeed.

**Fix.** `poolTotal()` in `reservations.ts`, called from `holdPool` **after** the pool lock. For an
`item:<id>` pool it re-reads `total_qty - repair_qty` and takes the smaller of that and the priced
total. Under the lock the vendor's edit can only be already committed (and visible), or still
waiting for this lock (and will then count this hold). An item deleted or archived since pricing now
has nothing to give. `InventoryService.addBlock` had the mirror of the same ordering and now takes
the lock before reading the quantity.

Pools whose size is not a vendor-editable row keep the size they were priced with — see §6, risk 1.

**Before / after.**

| | Unfixed | Fixed |
| --- | --- | --- |
| `p0-pass2`, 1 booking for 10 ∥ cut to 2, 6 rounds | **10 held, 2 owned** | held ≤ owned, every round |
| `B3`, 8 bookings for 5 each ∥ cut to 5, **10 rounds** | **20 held, 5 usable** | held ≤ usable, every round |
| Independent invariant (`live rental holds never exceed the stock the vendor owns`) | fired: `{used: 20, usable: 5}` | clean |

That last row matters on its own: the consistency checker caught the oversell *without being told
to look for it*, which is the evidence that §4's checks are not decorative.

---

### BUG-3 — "Pay together" during a capture deadlocks in PostgreSQL

**Severity: high.** A 500 on a payment screen with the customer's money in flight, reachable by an
ordinary double tap.

**What happens.** Two paths took the same two rows in opposite orders:

| | `startCheckoutPayment` | `paymentCaptured` (cart order) |
| --- | --- | --- |
| 1 | `checkouts` FOR UPDATE | `payments` by order id FOR UPDATE |
| 2 | **`bookings` FOR UPDATE** | **`payment_orders` FOR UPDATE** |
| 3 | **`payment_orders` FOR UPDATE** | `payments` (shares) FOR UPDATE |
| 4 | `payments` insert/update | **`bookings` FOR UPDATE** (via `applyPayment`) |

A textbook ABBA cycle on (`bookings`, `payment_orders`). `apps/backend/AGENTS.md` already states the
rule this broke: *"Take locks in a consistent order — booking row first … or two paths will
deadlock."*

**Fix.** One canonical order everywhere money moves — **checkout → payment order → booking →
payment**:

- `startCheckoutPayment` takes the open `payment_orders` row **before** the bookings.
- `paymentCaptured` (single payment) reads the payment row once *without* a lock, only to learn
  which booking it belongs to, locks that booking, then re-reads `FOR UPDATE`. Two concurrent
  captures still serialise: the second gets the booking lock, re-reads, sees `paid`, returns
  `already_done`.
- `paymentCaptured` (cart) no longer takes `FOR UPDATE` on the shares. That order's row is already
  held and nothing may touch its shares without taking it first, so locking them there only put
  `payments` ahead of `bookings` and recreated the cycle.

**Before / after.** (`pg_stat_database.deadlocks` read before and after each run.)

| | Unfixed | Fixed |
| --- | --- | --- |
| `p0-pass2`, 3 taps ∥ 1 capture, 3 runs | `deadlocks` 0→1 each run; one 500 each | `deadlocks` unchanged; 200/409 only |
| `B4`, **3 carts** × (2 taps + 1 capture) | **3 × HTTP 500, deadlocks +3** | 0 × 500, deadlocks unchanged |
| `B4` money outcome | — | 3 orders paid, every booking `confirmed`, each paid exactly once |

---

### BUG-4 — the website's rental form mints a new idempotency key per attempt

**Severity: medium.** A retry after a timeout — exactly when the booking may already have been
made — creates a *second* rental booking holding the stock twice.

**What happens.** `apps/web/.../rent/[vendorId]/RentView.tsx` called `newIdempotencyKey()` *inside*
`send()`, so every attempt carried a different key. The server keys on `(customer_id,
idempotency_key)`, so a different key is a different order. The catch block also cleared `sending`,
re-enabling the button at precisely the moment the risk is highest.

This is the exact failure the shared helper exists to prevent, spelled out in its own doc comment
(`packages/app-shared/src/idempotency.ts`). `BookView` and `CartView` use the helper and the mobile
app keeps a body-keyed ref — the website's rental form was the one site missed.

**Fix.** `RentView` now holds `idempotency('rent')` in a ref, keys on the request body, calls
`done()` after success, and guards re-entry with a ref as well as state — the same shape as
`BookView`.

**Regression coverage.** BUG-4 had no automated coverage at all, which is how it survived. Added
`apps/web/src/lib/idempotency-guard.test.ts`: it scans the website's source and fails if any
`Idempotency-Key` is given an expression that is not read through a held `keyFor(body)`, and a
second test asserts the three booking screens still send the header at all, so the first cannot pass
vacuously. Against the unfixed file:

```
not ok 5 - every Idempotency-Key the website sends is held across retries, not minted per attempt
    app\(customer)\rent\[vendorId]\RentView.tsx: Idempotency-Key: newIdempotencyKey()
```

The **server** behaviour is correct and intended — the header is the contract — and is pinned by
`p0-pass2` → "a retry WITHOUT an Idempotency-Key is a second booking that holds stock twice", which
documents what happens when a client omits it.

---

## 3. Stress results (part B)

All twelve scenarios executed. **502 HTTP requests** over the file (setup included; the
concurrent bursts are the "Load" column below), with 14 invariants, a deadlock-counter check and a
connection check after every single scenario.

| # | Scenario | Load | Result |
| --- | --- | --- | --- |
| B1 | Cold settings cache, default pool | 16 bookings ∥, `DB_POOL_MAX=10` | 16 × 201, 160 units held, no 500 |
| B1b | Same, cache emptied between rounds | 3 × 12 bookings ∥ | 36 × 201 |
| B2 | Admin saves settings mid-burst | 12 bookings ∥ 1 settings save | 12 × 201 + 200; every advance a whole percentage (25 or 40) of its own total, commission ≤ advance |
| B2b | Repeated saves against a stream | 3 × (8 bookings ∥ 1 save) | 24 × 201, no 5xx |
| B3 | Stock cut during bookings | 10 rounds × (8 bookings ∥ 1 cut) | held ≤ owned every round; holds exactly match the 201s |
| B4 | Parallel checkout and capture | 3 carts × (2 pay taps + 1 capture) | no 5xx, no deadlock, 3 orders paid, each booking paid once |
| B5 | Client never hears back, then retries | 1 abandoned + 1 retry | same booking id returned, 25 units held once |
| B5b | Impatient retry storm | 1 abandoned + 4 taps ∥ | all 4 return the first booking id; one booking |
| B6 | Webhook flood + delayed capture | 10 deliveries ∥ + 1 delayed | 1 paid row, 2 notifications; the delayed one refunded in full, booking stays `expired` |
| B7 | Sweep ∥ cancel ∥ capture | 6 rounds | always closed (`expired` or `cancelled_by_customer`), stock 0, money taken once and fully returned |
| — | Cart rollback | 1 two-line cart, second line short | 409 with `itemIndex: 1`; zero checkouts, bookings, lines, holds |
| — | Rollback burst | 12 bookings ∥ for 10 units | 1 × 201, 11 clean 409s, no 5xx, no connection leak |

**On B5 being meaningful.** The first version of B5 aborted after a fixed 20 ms and passed — but the
server had never received the request, so the "retry" was really the first booking and *any* key
would have passed. It now hangs up only once the booking is confirmed present in the database, and
asserts that before retrying. The vacuous version is recorded here because it is the kind of test
that looks like evidence and is not.

---

## 4. Database consistency

`test/p0-invariants.ts` runs **14 invariants** after *every* stress scenario, not only the ones each
test was aimed at. All clean on the final run.

| Requested check | Invariant(s) | Result |
| --- | --- | --- |
| No duplicate booking from retries | no two bookings share one customer idempotency key; same for checkouts | ✅ clean |
| No overlapping bookings where prohibited | no two live reservations overlap on one resource; a vendor day-slot is taken at most once | ✅ clean |
| Reserved inventory never exceeds valid stock | live rental holds never exceed the stock the vendor owns (peak-concurrency, the way `peakUsed` computes it); a confirmed engine booking holds everything it needs; a closed booking holds nothing | ✅ clean |
| No orphaned payment orders | an order with no shares; a paid order still holding `created` shares; an order worth ≠ the sum of its shares | ✅ clean |
| No duplicate payment capture | no booking paid for twice; one provider payment id never on two standalone payments; one payment id never covers two orders | ✅ clean |
| No unreleased database connections | `pg_stat_activity` shows 0 `idle in transaction` after every scenario; pool size stays within `DB_POOL_MAX` | ✅ clean |
| Deadlock counter unchanged | `pg_stat_database.deadlocks` compared before and after each scenario | ✅ unchanged in all 12 |

**The checks are not vacuous.** Reverting BUG-2's fix made the oversell invariant fire on its own,
naming the row: `live rental holds never exceed the stock the vendor owns (1 row: {pool_key:
"item:18f0b138…", used: 20, usable: 5})`. Reverting BUG-3's made the deadlock counter move.

One of these invariants was wrong when first written, and was corrected against the schema rather
than worked around — see §5.

---

## 5. Failures that were the tests' fault, not the product's

Recorded because "the test failed, so I changed the test" is exactly the move that hides bugs, so
each of these deserves the scrutiny.

### Two wrong assertions

1. **Capture ∥ cancellation.** I asserted at most one payment row; the database had two. The second
   was a `type: 'refund'` bookkeeping row — the capture confirmed the booking and the cancellation
   then refunded 90 % per the cancellation tier. Correct behaviour; the assertion now counts
   `type <> 'refund'` and additionally checks that no more was refunded than was taken.
2. **Delayed capture for an expired cart.** I asserted one refund of the order total; there were two,
   one per booking. A cart's money goes in as a share per booking and comes back the same way. The
   assertion now checks the shares sum to the order total and all carry the same payment id.

No business rule, guard, isolation level or authorization check was altered in either case.

### One wrong invariant

The consistency checker asserted that a provider payment id never appears on two payment rows. A
cart is paid with a single provider payment whose id is written to every share —
`payments.order_group_id`'s own column comment says so (*"razorpay_payment_id is then shared"*), and
the unique index carries `WHERE order_group_id IS NULL`. The invariant now matches the schema, and a
second one was added for what the schema *does* forbid: one payment id covering two different
orders.

### Two leaks these new tests introduced, and what they cost

The first full-suite run after adding the stress spec came back **18 failures across 6 suites** —
all of them caused by the new tests, none by the product:

- **`platform_settings` left modified.** B2 and B2b save new advance and commission percentages
  through the real admin endpoint. That row is a singleton which `t.reset()` does not truncate, so
  a 45 % advance stayed behind and became every later suite's advance — `engine-types.spec.ts`
  then read `advancePaise: 9000000` where it expected `5000000`.
- **`DB_POOL_MAX` left narrowed.** `p0-pool-deadlock.spec.ts` set it to `4` at module scope.
  `process.env` is shared by every spec in a `--runInBand` process, so every suite loaded after it
  built a four-connection pool.

`apps/backend/AGENTS.md` states the rule both broke: *"Tests share one database, so anything a test
changes outside the tables `t.reset()` truncates … has to be restored in a `finally`."* Both now
snapshot and restore — the settings row in an `afterEach` that runs before any other assertion, the
environment variable in an `afterAll`.

This is worth reporting rather than quietly fixing. Had the stress spec been added without the
rest of the suite being re-run, it would have produced a green stress run and a broken suite, and
the broken suite would have looked like a product regression from the four fixes.

### A pre-existing version of the same leak

Chasing that failure turned up the same shape in `test/settings.spec.ts`, which was there before
this pass. It restores `platform_settings` in `beforeEach` — defending itself from whatever ran
before it — but never on the way out, and its last test leaves a 90 % advance behind. Every suite
that runs after it prices bookings with that, and which suites those are depends on the order Jest
happens to pick. The suite is green today by luck of ordering, not by construction.

Fixed symmetrically: the restore is now also an `afterAll`, with the cache invalidated. Test-only
change, no product behaviour touched. Worth noting as a class: `t.reset()` truncates five tables,
so **any** suite that writes outside them is one reordering away from breaking a different suite.
A shared safety net in `helpers.ts` would be stronger than per-suite discipline, but it would
change the starting state for every existing suite, so it is flagged here rather than taken
unilaterally.

---

## 6. Remaining risks and untested cases

**Risks (found, deliberately not changed):**

1. **Pool sizes other than rental stock are still read before the lock.** `poolTotal` re-reads only
   `item:<id>` pools. A service's `maxConcurrent`, a vendor's staff head-count and a day's guest
   capacity keep the value they were priced with. Deliberate: unlike stock, **no** guard anywhere
   stops a vendor lowering `maxConcurrent` below what is already booked (`catalog.service.ts` does
   not check committed holds), so the concurrent case reaches a state the sequential case reaches
   anyway. Closing the race before deciding what lowering a limit should *mean* for existing
   bookings would fix the wrong half. **Needs a product decision before launch.**
2. **The vendor-calendar race is closed only by a foreign-key lock.** `checkVendorCalendar` reads
   `availability` without locking the vendor, while `block()` takes the vendor row `FOR UPDATE`. It
   holds because inserting the booking takes `FOR KEY SHARE` on the parent `vendors` row for the
   foreign key, which conflicts. That was inferred, so it was then measured directly with two
   Postgres sessions: the insert shows up as a `RowShareLock` on `vendors`, and `block()`'s
   `SELECT … FOR UPDATE` waits behind it. Behaviourally it is also covered by an 8-step stagger
   sweep that lands on both sides of the window (at 5 ms the booking wins, at 15 ms the block does,
   never both). What was missing was that nothing *said* so, so a future reordering could reopen it
   silently — `checkVendorCalendar` now carries a comment naming the dependency and the test that
   notices. **Still incidental rather than intentional**: taking the vendor row explicitly, as
   `BookingsService.request` does, would be the real fix.
3. **`DB_POOL_MAX` defaults to 10.** BUG-1 is fixed, but ten concurrent in-transaction requests still
   saturate one API server's pool, and any *future* pool query issued from inside a transaction
   brings the deadlock straight back. Raising the default is worth considering;
   `p0-pool-deadlock.spec.ts` is written to fail loudly if such a query reappears.
4. **Idempotency is only as good as the client.** The server contract is correct, and both clients
   that create bookings now have a guard enforcing their side of it. `apps/partner` sends no
   idempotency keys at all — vendors do not create bookings — so nothing there to guard. The
   residual risk is narrower than it was: a *new* client, or a new transport that does not go
   through these screens, would still be unguarded.

5. **Test isolation is per-suite discipline, not structural.** `t.reset()` truncates five tables;
   anything else a suite writes — `platform_settings`, sequences, `process.env` — it must put back
   itself. Three suites needed that fixing this round (§5). Nothing enforces it, so the next one
   will be found the same way: by a different suite failing for reasons that look unrelated.

**Not tested at all (coverage statement, not a judgement):**

- **Sustained load.** The largest burst here is 16 concurrent requests. These are correctness probes
  under contention, not a load test: no throughput, latency or saturation figures were produced.
- **Multi-server behaviour.** Every test runs one API process. `FOR UPDATE SKIP LOCKED` across
  several servers is exercised only by running the same timers twice in one process.
- **Refund-provider failure and retry** beyond what `checkout-pay.spec.ts` already covers.
- **Payouts and commission dues** under concurrency.
- **Connection behaviour over hours** — leaks that need many cycles to show, and
  `idle_in_transaction_session_timeout` actually firing.
- **The mobile apps' booking flows** end to end against a real server. The new mobile guard is a
  static check on the source, not a runtime test of the app's retry behaviour.

---

## 7. P0 decision by category

Based only on scenarios that were actually executed.

| # | Category | Decision | Basis |
| --- | --- | --- | --- |
| 1 | Booking availability concurrency | **PASS** | 8-way slot race, 6-way accept race, 3-team pool under 10, per-day limit under 8; exclusion constraint and advisory locks hold; DB state asserted every time |
| 2 | Rental inventory concurrency | **PASS** *(after BUG-2)* | 10-way, 8-way, uneven-quantity and two-item-cart races; 10 rounds of stock-cut-during-booking; peak-concurrency oversell invariant clean throughout |
| 3 | Booking hold expiry and release | **PASS** | expiry before sweep, double sweep, expire-unpaid, late payment after lapse, 4 rounds of payment ∥ sweep, 6 rounds of sweep ∥ cancel ∥ capture |
| 4 | Payment-to-booking consistency | **PASS** *(after BUG-3)* | 10-delivery webhook flood, verify ∥ webhook ∥ reconcile, delayed capture, capture after cancel, amount mismatch, 3 carts × (2 taps + capture); deadlock counter unchanged |
| 5 | Duplicate submissions and retries | **PASS** *(after BUG-4)* | 8-way same-key submits, same-key checkouts, real abandoned-request retries, 4-tap retry storm on an unseen success; guards now enforce the client side in both the website and the mobile app |
| 6 | Vendor/admin changes during checkout | **PASS** *(after BUG-1, BUG-2)* | stock cut, self-block, service deactivation, calendar block (stagger-swept), settings saved mid-burst |
| 7 | Database consistency and connections | **PASS** | 14 invariants after each of 12 scenarios, all clean; 0 `idle in transaction`; pool bounded; deadlocks unchanged; checks proven non-vacuous by reverting BUG-2 and BUG-3 |
| 8 | Load and multi-server behaviour | **NOT TESTED** | out of scope this pass; see §6 |

**Overall: the four areas in the brief PASS on this evidence, with category 8 untested and risk 1
open as a product decision.** Categories 1–7 were each executed as described; none is marked passed
on inference.

### Verification runs behind this report

| Check | Result |
| --- | --- |
| `apps/backend` full suite (`jest --runInBand`) | **380 passed, 2 skipped, 0 failed** across 36 suites (9 min); run twice, same result |
| `apps/backend` typecheck (`tsc --noEmit`) | clean |
| `apps/web` tests (`node --test`) | 70 passed, 0 failed |
| `apps/web` lint + typecheck | clean |
| `apps/customer` tests (`jest`) | 146 passed across 26 suites, 0 failed |
| `apps/customer` lint (`tsc --noEmit`) | clean — **but only after a fix; see below** |
| `packages/app-shared` tests + lint | 37 passed, 0 failed; clean |

**A check this table was missing.** The first version of this table ran the mobile app's *tests* but not its
*typecheck*, and the new `apps/customer/src/lib/idempotency-guard.test.ts` broke the latter: it imported
`node:fs`/`node:path` and used `__dirname`, none of which exist for that app — its `tsconfig.json` sets
`"types": ["jest"]` and it ships no `@types/node`. `npm run lint` there exited 2 on five errors while
`npx jest` was perfectly green, so running only the tests hid it. The guard now reaches for the built-ins
the way `src/i18n/i18n.test.ts` already does (`jest.requireActual('fs')` with the shapes typed in place,
`process.cwd()` for the root); `tsc --noEmit` is clean and both guard tests still pass. The second test —
which fails if no source files are scanned — is what proves the new root is right rather than empty.

Each of the four fixes was reverted in isolation, the regression re-run, the original failure
observed, and the fix restored (sources byte-compared against their pre-revert copies afterwards).

**Nothing was committed or pushed. No production data was read or written. No real money moved.**
