# Phase H — Admin Intelligence, Fraud Detection & Platform Management

**Date:** 2026-11-27 · **Scope:** the last phase — what the team needs to see the platform whole:
what is going wrong, what it earns, where it operates, and what everyone was told.

| Area | Verdict |
| --- | --- |
| DATABASE | **PASS** — one migration; 7 tables, 4 columns, 4 triggers (3 append-only + one-level), 18 indexes |
| MODULE 1 — Fraud detection | **PASS** — 8 documented rules, scores, cases, investigation; **nothing automatic** |
| MODULE 2 — Revenue | **PASS** — booked / collected / earned kept apart, by day, month, category and city |
| MODULE 3 — Cities | **PASS** — coverage, city-wise vendors and bookings, safe archival |
| MODULE 4 — Categories | **PASS** — subcategories, images, and two rules that keep existing vendors valid |
| MODULE 5 — Broadcasts | **PASS** — targeting, preview, send, delivery, consent, duplicate-proof |
| MODULE 6 — Audit logs | **PASS** — correlation id on every row, append-only, admin login recorded |
| MODULE 7 — Vendor performance | **PASS** — ten measures, every formula published, blanks instead of guesses |
| MODULE 8 — Dashboard | **PASS** — risk counts, city breakdown, recent activity behind the right role |
| MODULE 9 — Security | **PASS** — every route checked from the wrong role, from both apps, and from no token |
| MODULE 10 — Testing | **PASS** — backend 61, live API 111, panel 92 |
| EARLIER PHASES | **UNTOUCHED** — Phase H reads; it adds no money column and starts no payment |

---

## STEP 1 — The audit, and what it decided

Phase H's brief is largely about things that were **already there**. The audit came first, and it
removed more work than it added:

| Already there | So Phase H does not rebuild it |
| --- | --- |
| `admin_audit_log` | actor, action, target, timestamp and before/after, at 26 call sites |
| `system_alerts` + resolve | an operational alert queue, used today for the SMS budget |
| `cities` + `is_active` + create/edit | including a guard that refuses to close the last open city |
| `categories` + `is_active` + sort order + `template` | `template` **is** the "category-specific fields" the brief asks for, checked server-side |
| `notifications` + `device_tokens` + the `pg_notify` dispatcher | one notification, in the recipient's language, with push and retries |
| `bookings`, `payments`, `refunds`, `payouts`, `reviews`, `delivery_runs`, `disputes` | every number Modules 2 and 7 need already exists |
| `@AdminRoles`, `@StepUp`, `AdminGuard` | four roles, a check on every request, TOTP at login, step-up for sensitive actions |

So the migration is six things: the risk tables, the broadcast tables, city coverage, category
parents and images, an announcement opt-out, and the two gaps in the audit log.

**Rollback.** The migration has a complete `-- migrate:down`, and it is not merely written — it was
**rehearsed**: every statement in it was executed against the development database inside a
transaction and then rolled back, so the SQL is proven to run and the schema is proven unchanged
afterwards. Worth saying plainly, because the project's migration runner only applies `up`: undoing
this means running the down section by hand and deleting its `schema_migrations` row. The down path
is ordered to respect every foreign key (indexes, then triggers, then functions, then columns, then
tables, children before parents) and uses `IF EXISTS` throughout, so a partial rollback can be
re-run.

**What was genuinely missing, and is now there:** a correlation id on audit rows; any protection of
the audit log from being rewritten; a record of admins logging in; and a way for a person to switch
announcements off.

---

## MODULE 1 — Fraud detection

Eight rules, each counting one thing over one window. The catalogue lives in `risk.rules.ts` so the
weights and the reasoning sit next to each other and are reviewed together — and the panel publishes
it, because a reviewer asked to act on a number deserves to know what produced it.

| Rule | Fires when | Points |
| --- | --- | --- |
| Repeated sign-in attempts | six codes requested, or ten failed attempts, in a day | 20 |
| Unusual number of bookings | eight or more created in a day | 15 |
| Repeated payment failures | five or more failed payments in a day | 15 |
| Repeated refund requests | three in a month, with a repeat on one booking or two refusals | 20 |
| Unusual coupon usage | five redemptions, or ₹20,000 of discount, in a month | 15 |
| New account, immediate high-value booking | ₹1,00,000 within an hour of signing up | 15 |
| Repeated vendor cancellations | three cancellations of confirmed bookings in a month | 25 |
| Unusual inventory corrections | ten write-offs, or 100 units moved, in a week | 20 |

A subject's score is the sum of its live signals over thirty days, **capped at 100** — the cap is
what stops one noisy rule firing repeatedly from manufacturing certainty out of repetition. At
**40** a case opens and a person is asked to look. That is the only automatic consequence in the
module.

### 1.1 The line this module does not cross

The brief says a risk score is not proof and that serious actions need authorized human review.
That is enforced structurally rather than remembered:

**No code path from a case to an account.** `RiskService` can insert a signal, open a case, record a
note and close one. It cannot block a customer, suspend a vendor, cancel a booking or hold a payout
— those live on their own routes, with their own roles and their own step-up. Closing a case as
"acted on" *records that somebody decided to act*; somebody then goes and does it, deliberately,
where that action has always lived.

The live script checks all four of those after a decision: the vendor is still `approved`, the
customer is not blocked, no booking moved, no payout is held.

**The vocabulary is observational.** Nothing in the module or the screen says "fraud", "fraudster"
or "guilty". It says *signal*, *score*, *case* and *look*. A screen that says anything stronger will
be read as a verdict by somebody in a hurry.

**The thresholds are honest about themselves.** They are set where an ordinary customer does not
reach them, and they are documented — but they have never been tuned against real fraud, because
this platform has not seen any. The panel says so, in the rules tab, next to the numbers.

### 1.2 What is deliberately not collected

`evidence` holds counts, rates and internal ids. **No phone numbers, no OTP codes, no payment
instruments, no IP addresses, no message contents.** A reviewer who needs to telephone a customer
opens the customer record, where support already has the number and where reading it is itself a
role-checked act — and the case file says so rather than leaving them to wonder.

One consequence worth stating: the sign-in rule only counts codes requested for accounts that
**exist**. A code requested for a number nobody has registered is already handled by the per-IP and
per-phone limits in `auth`, and turning it into a risk row would mean storing a phone number
belonging to no user — the one piece of personal data this module has no reason to hold.

### 1.3 Idempotent by construction

Running the detector twice must not double anybody's score. The window start is pinned to the top of
the hour minus the rule's reach, and `risk_signals_once` is unique on (subject, rule, window start),
so a second scan in the same hour inserts nothing. A score that grows every time somebody presses a
button is not a score.

---

## MODULE 2 — Revenue

**Three numbers that are not the same number**, and the reason to keep them apart is that treating
any two as one is how a marketplace talks itself into believing it is profitable:

| | What it is | Basis |
| --- | --- | --- |
| **Gross booking value** | what customers agreed to pay vendors — the size of the marketplace, almost none of it EventSeva's | the event day |
| **Collected** | money that actually arrived, less money sent back | the day each moved |
| **Platform income** | commission on bookings that *happened*, plus promotions sold, less discounts EventSeva funded | the event day, delivered only |

Each figure carries its basis in the response and in words on the screen. Deposits appear in
collected, because they moved, and nowhere in income, because they were never earned.

**Commission is recognised on delivery.** The existing dashboard counted commission on `confirmed`
and `completed` together; the existing summary report counted `completed` only. Both were defensible
alone and together they were a contradiction. Phase H picks one and says why: a confirmed booking
can still be cancelled and refunded, and a figure that has to be taken back was never income. What
is confirmed and still ahead appears as `commissionExpected` — a forecast, labelled as one, never
added in. **No stored value and no other endpoint changed**; this is a reporting choice in one new
place.

Also here: daily and monthly series, category-wise and **city-wise** (the *event's* city — revenue
belongs where the money was spent, the same basis Phase G's coupon restrictions use, so the two
reports agree), and cancellation statistics split by who caused them, because a customer cancelling
is a refund question, a vendor cancelling is a supply question, and never answering is a
response-time question. One combined rate answers none of them.

Every aggregate casts to `bigint` before summing. `amount_paise` is an `integer` and int4 stops at
₹2.14 crore — a sum over a busy month would overflow silently, which is the kind of bug that only
appears once the platform is doing well enough for it to matter.

---

## MODULE 7 — Vendor performance

Ten measures, every formula written into the file and published to the panel:

```
completed / accepted / rejected / expired        counts, from booking status
cancellationRate    cancelled_by_vendor ÷ (confirmed + completed + cancelled_by_vendor)
acceptanceRate      accepted ÷ (accepted + declined + never answered)
rating              mean of visible reviews on bookings in the window
responseMinutes     median minutes from the request reaching the vendor to the vendor answering
onTimeRate          deliveries finished by the promised window ÷ deliveries finished
disputeRate         dispute cases about this vendor ÷ earning bookings
repeatCustomerRate  customers who booked more than once ÷ customers who booked
```

**A dash is not a zero.** Each metric has a minimum sample (3 to 10) and below it the value is
`null`, shown as "—" with the sample count behind it. A vendor with three bookings, one of which was
cancelled, does not have a 33% cancellation rate; they have three bookings. That is how the brief's
"do not penalize new vendors" is honoured — not by softening the number but by declining to produce
one.

**There is deliberately no overall score.** A composite would have to decide what a missing metric is
worth, and every answer is wrong for somebody — the vendor in a category that never produces a
delivery run most of all.

Two smaller choices: the median rather than the mean for response time, because one request answered
after a three-day holiday would drag a mean until a vendor who normally replies in ten minutes looks
like one who never replies; and the rating computed from reviews in the window rather than read from
`vendors.rating_avg`, which is the all-time average and would not move when the window did.

---

## MODULE 3 — Cities

`GET /v1/admin/cities/:id` now answers the question somebody actually has before closing a city:
how many vendors, how many users, how many events, and **how many bookings are still ahead**.

**Service coverage** is a join table, and no rows means every active category — a new city works
without being configured first, the same "empty means unrestricted" rule as Phase G's coupon
restrictions and Phase H's broadcast targeting.

Plus city-wise vendors and city-wise bookings, and **safe archival**: `DELETE` removes a city only
when nothing points at it (a typo, a market decided against before anybody signed up). Otherwise it
returns 409 naming exactly what is in the way and pointing at deactivation — because `events.city_id`
and `vendors.city_id` are how an old booking knows where it happened, and deleting the row either
breaks that or rewrites history.

---

## MODULE 4 — Categories

Subcategories and images, added so that **nothing existing moves**: `parent_id` is NULL on every
category that was there before, which is what the apps show today and keep showing.

Two rules hold the rest of the system still, and both are enforced rather than remembered:

1. **One level.** A subcategory cannot have subcategories — enforced by a database trigger, in both
   directions (a child cannot gain children; a parent cannot become a child). Arbitrary depth would
   turn twenty files of category queries into recursive CTEs for a shape nobody asked for.
2. **A child cannot change how things are booked.** `booking_type` and `template` are what the
   pricing engine validates services against, so a child inherits both and the update route refuses
   to set either on one. And re-parenting a category that **already has vendors** under a parent
   booked a different way is refused outright (`CATEGORY_WOULD_REPRICE`) — otherwise the move would
   retroactively change the rules their existing services and prices were built under.

Hiding a parent with live children is refused rather than cascading, so an admin retiring a branch
sees how much of it there is. Deletion follows the same rule as cities.

---

## MODULE 5 — Broadcasts

An announcement is a **fan-out over the notification system that already exists**, not a second
channel: one ordinary row in `notifications`, in the recipient's own language, through the same push
dispatcher as a booking confirmation. The inbox, the unread badge and the delivery retries all work
without anything new being written.

Four things stop it being dangerous:

**Consent.** `users.announcements_opt_out` excludes a person from every broadcast and from nothing
else — a vendor who has switched announcements off still hears that a customer booked them, because
that is the service they signed up for rather than a campaign.

`GET`/`PATCH /v1/me/notification-preferences` is the person's own switch, and **both apps now have
it**, on their notifications screen. That part was nearly left out: the route was written, the
broadcast respected it, and nothing in either app could set it — which would have made "preference"
the wrong word for it, and would have contradicted a comment in this very module saying a setting an
admin can see but the person cannot change is a note rather than a preference. The line under the
switch names what keeps arriving either way, because a toggle that quietly stopped a booking
confirmation would be a worse failure than never having offered one.

**No duplicates, enforced rather than checked.** `broadcast_recipients` has a primary key of
(broadcast, user). A retry, a double-click, two admins pressing send at once, a send that crashed
halfway — all converge on one notification each, because the second insert is refused by the
database rather than by a race we hope to win.

**A rate limit on campaigns**, not just on requests: five a day, ten minutes apart, platform-wide.
The constraint being protected is not the bill — announcements are in-app — it is attention, and
that failure is permanent in a way a missed campaign is not.

**Content validation on the server**: both languages required, lengths enforced by the database too,
control and zero-width characters stripped, and **at most one link, which must be https** — `http://`
in a message from the platform teaches exactly the wrong habit to people who will later be phished.

Sending is `super` only and asks for a fresh 2FA code. It is the one button in the panel that
reaches everybody at once and cannot be taken back.

The preview shows the **real** audience before anything goes out, including who it will miss and
why — an admin reading "reaches 1,840 of 2,000" learns something true; one reading "reaches 1,840"
may well assume it is everybody.

---

## MODULE 6 — Audit logs

### 6.1 The correlation id

`booking_state_history` has recorded which HTTP request caused each state change for some time, by
reading a transaction-local setting the connection helper puts in place at `BEGIN`. The audit log
now reads the same setting, so one request that suspends a vendor, writes an audit row and closes
their open bookings carries **one id across all three tables**. `X-Request-Id` on the way in is
honoured if it looks like an id, otherwise one is minted, and either way it comes back on the
response — so a support ticket quoting a request id leads straight to everything it touched. The
audit page filters on it.

### 6.2 One way to write an audit row

There were twenty-six hand-written `INSERT INTO admin_audit_log` statements across eighteen files.
They were all correct and there was nowhere to add a sixth field. They now all go through
`writeAudit()`, which adds the request id and runs `redact()` over the snapshots.

`redact()` drops values whose key looks like a secret — passwords, TOTP secrets, recovery codes, OTP
codes, tokens, gateway keys, account numbers — recursively. It is a denylist and denylists leak, so
it is a second line of defence; the first is passing the helper only what the log is for.

### 6.3 Append-only

A trigger refuses `UPDATE` and `DELETE` on `admin_audit_log`, on `risk_case_events` and on
`broadcast_recipients`. The application never does any of those, so the trigger costs nothing and
closes the case where somebody with a database session tidies up after themselves. A migration that
genuinely needs to rewrite history can drop it, do it and put it back — deliberately, in a reviewed
file.

### 6.4 The two gaps the brief named

**Admin login** was the one administrative act that left no trace at all. It now writes
`admin.login`, and a failed attempt on a real account writes `admin.login_failed` with *why*
(credentials or second factor) and nothing from the request body — no password, no code, not even
their lengths. Failures against an email nobody has are not recorded: there is no actor to attribute
them to, and writing whatever string was submitted into a log that reads as a list of identities
would be recording unvalidated input as if it were a person.

**Permission changes** have no HTTP route, and that is the safer design — an API that can turn a
`verifier` into a `super` is a privilege-escalation surface this platform does not need. Roles are
set by `pnpm create-admin`, which now writes an `admin.create` row saying the role and that it came
from the CLI. The one place permissions change was the one place nothing was recorded.

---

## MODULE 8 — The dashboard

The overview gains open risk cases, high-band cases, signals in the last 24 hours, scheduled
announcements and a **city breakdown** on the same basis as the revenue page, so the two agree.

Recent administrative activity is a **separate `super`-only route**, not a field on the dashboard.
The full audit log is already `super` only; a live feed of the same rows on a page every admin can
open would quietly undo that — the kind of leak that happens because a widget looked harmless rather
than because anybody decided it.

Panel: four new screens (Risk, Revenue, Vendor performance, Announcements), the roles map extended,
and a nav badge for the risk queue.

---

## MODULE 10 — Testing

| | |
| --- | --- |
| `apps/backend/test/admin-intelligence.spec.ts` | **61 tests** across all eight modules |
| `apps/backend/test/admin-intelligence-races.spec.ts` | **7 tests** — concurrency and volume (§7) |
| `apps/backend/scripts/verify-phase-h.sh` | **111 checks** over HTTP against a running server |
| `apps/admin/src/lib/intelligence.test.ts` | the panel's own rules, 10 tests |
| `apps/admin` | **92 tests**, `tsc --noEmit` exit 0 |

Everything the brief lists is covered: fraud rule accuracy, false-positive handling, revenue
reconciliation, city CRUD, category CRUD, existing-reference preservation, broadcast authorization,
duplicate notifications, audit log integrity, vendor performance calculations, role restrictions.

### 10.1 What the tests found

**The detector could not see the hour it was running in.** The scan window was pinned to the top of
the hour at *both* ends, which was tidier and silently wrong: everything since the boundary fell
outside the half-open range. The fifty-first failed payment of the morning would not have appeared
until the clock struck. The start stays pinned — that is what makes a re-run a no-op — and the end
is now `now()`.

**A new table escaped the test harness entirely.** `reset()` truncates a handful of tables `CASCADE`,
which reaches everything with a foreign key into them — and `risk_signals` has none, because its
subject is polymorphic (a user *or* a vendor). Signals survived between tests while the people they
were about did not, so the next test's detector opened cases against vendors that no longer existed.
The table is named explicitly now, with a note that any future table identifying its subject by
id-without-a-reference needs the same.

**A greedy redaction rule caught a boolean.** The login-failure row recorded `passwordOk: false` —
nothing secret — and `redact()` dropped it, because the key contains "password". The rule stayed and
the field moved: a denylist that occasionally over-redacts is the correct trade, and the fix for a
false positive is to name the field after what it means rather than after the secret it is about.

### 10.1a Two defects the concurrency and volume tests found

Both were in Phase H's own code, both were invisible to every test that existed before, and neither
would have raised an error in production — which is the point of the standard that asks for them.

**The detector over-reported what it had done.** Three overlapping scans each answered *"I opened a
case"* when one of them had. The database was right throughout — `risk_cases_one_live_per_subject`
kept it to a single case — but the count the endpoint returned, and the sentence the panel prints
after "Run the detector now", was wrong by a factor of three. The cause was a one-word mistake:
`openCase` returned `!live`, where `live` was the *optimistic read taken before the insert*. The two
runs that lost the race still had an empty read, so they reported opening a case they had just been
refused. It now reports what the call actually did.

Worth stating plainly: a sequential test could never have found this, because sequentially the read
is always right.

**Paged lists could show one row twice and another never.** `ORDER BY score DESC, lastSignalAt DESC`
with `LIMIT`/`OFFSET` *looks* ordered. With sixty subjects on the same score and timestamps written
by one statement, it is not ordered at all — Postgres may return them differently for page 1 and
page 2, so a subject appears on both and somebody else is never shown. The volume test caught it as
"49 unique ids across 50 rows".

Nothing errors when this happens. A reviewer works through the risk queue and simply never sees
somebody. Every paged query in the phase now ends with a unique tiebreaker: the risk subjects and
cases, the announcements, the vendor scorecard, and the city vendor and booking lists.

**A third finding was the product defending itself.** The volume seed tried to insert bookings
directly into `completed` and was refused — *"booking … cannot move from new to confirmed"* — by the
state machine in `booking_state_moves`. The seed was wrong, not the trigger: it now walks
`pending_vendor → awaiting_payment → confirmed → completed` in four bulk statements, because
dashboards tested on rows the product cannot produce are dashboards tested on nothing.

**This phase's own spec poisoned four others.** `reset()` empties the tables people and bookings
live in; cities and categories are seed data and survive it. One test renamed a seed category to
prove that a category edit gets audited, and left it renamed — so two specs that assert on the
seed Hindi names failed, in files Phase H never touched. Two fixes, because one was not enough: the
test uses a throwaway category now, and the spec restores every seed category's name, icon and
booking rules in `afterEach` regardless. The lesson is narrower than "clean up after yourself": in
a suite where some tables are truncated and some are not, **the ones that are not are shared
mutable state**, and a test that writes to them is writing to every test that follows.

**Two specs asserted that the audit log contained exactly a given list of actions**, and Phase H
added `admin.login` to it — correctly, because the brief asks for admin logins to be recorded. The
assertions now filter to the actions under test. Worth noting as a shape: an exact-equality
assertion against an append-only log is a test that will break every time somebody records
something new, whether or not it was right to.

**The panel's role test caught an ambiguity in a file, not a bug in a route.** Revenue and vendor
performance began as two controllers in one file, which meant two `@Get()` routes at the same empty
path with different `@AdminRoles` — and the test that reads those decorators to check the menu
agrees with the server read the first and concluded support could not open the performance page. The
test was right about the ambiguity even though the server behaved correctly: a file needing a comment
to say which decorator applies to which route will eventually be read wrong by a person too. They are
two files now.

### 10.2 What the live script had to be taught

Six checks failed on the first live run, and **none of them were product faults** — all six were the
harness measuring the development database rather than the feature. Worth recording, because each one
is a way a verification script can quietly lie:

* the script cancelled three bookings itself to make a rule fire, then asserted that deciding a case
  cancelled nothing — counting its own setup;
* collected revenue is platform-wide, and comparing it against one booking's value only held on an
  empty database;
* likewise earned commission — what the check actually meant was "adding a confirmed booking moves
  the forecast and not the earned figure", which is what it now says;
* Devanagari does not survive the round trip through a Windows console, so comparing a Hindi title as
  a shell literal was testing the terminal's encoding. The comparison happens inside Postgres now;
* the campaign rate limit is a real product rule, tested deliberately further down — and also
  platform-wide and rolling-daily, so a previous run used up the day's allowance and this one could
  never send anything;
* a customer who opts out *after* an announcement has arrived still has that announcement. Consent
  takes effect when it is given; the check now asks about the next one.

---

## Security and optimization (Module 9)

| Asked for | How |
| --- | --- |
| Strict RBAC | `@AdminRoles` on every new route; checked from the wrong role in both the spec and the live script |
| Resource ownership | the risk subject, the city, the category and the announcement are all resolved server-side from the path; nothing takes an owner from the body |
| Audit trail protection | append-only triggers on the log, on case history and on delivery records |
| Input validation | DTOs on every route, plus database CHECKs on lengths and states |
| Query optimization | each dashboard is a handful of grouped queries, not per-row subqueries; the scorecard joins six aggregates in memory rather than correlating per vendor |
| Database indexes | 18 added, including `bookings (day, status)` and a **sargable** `payments (paid_at)` — the reports compare against an instant range precisely so the column stays bare, and an index on the converted expression would only help the non-sargable form they exist to avoid |
| Aggregation over full-table reads | every figure is a grouped aggregate over an indexed range |
| Rate limiting | the campaign limit; the global limiter already covers the transport |
| Safe exports | unchanged — Phase H adds no new export |
| No sensitive information in analytics | risk evidence is counts and ids; the dashboard carries counts, never names |
| No automatic destructive fraud actions | §1.1 — and verified by four checks after a decision |

---

## Against the global engineering standards

Graded honestly. Where the evidence is weaker than "verified", it says so rather than claiming the
standard is met because the code looks right.

| # | Standard | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | Architecture | **PASS** | Audit first (§STEP 1) — seven of the brief's asks were already built and were not rebuilt. Existing `AdminGuard`, `@AdminRoles`, `@StepUp`, `notify()`, `PublicCache`, `RangeQuery` reused. 26 hand-written audit inserts collapsed into one helper. No new dependency |
| 1 | Thin controllers | **PARTIAL** | Risk, revenue, performance and broadcasts put their logic in services. The city and category routes keep theirs in the controller, matching the file they were added to — the standards also say to follow established conventions, and these two pull in opposite directions. Stated rather than silently chosen; moving them is a refactor of files Phase H otherwise only extends |
| 2 | Database | **PASS** | Types, FKs, CHECKs, partial unique indexes, transactions for every multi-step write, 18 indexes chosen from the queries that exist, pagination everywhere, no N+1 (the scorecard joins six aggregates in memory rather than correlating per vendor) |
| 2 | Safe rollback | **PASS (rehearsed)** | Every statement of `-- migrate:down` executed against a real database inside a transaction, then rolled back; schema verified unchanged afterwards. The runner applies `up` only, so undoing means running the down section by hand and deleting its `schema_migrations` row — written down rather than assumed |
| 2 | Preserve existing records | **PASS** | Additive only: new tables, four nullable/defaulted columns. `parent_id` is NULL on every existing category, `announcements_opt_out` false, `request_id` null on rows written before it existed |
| 3 | API | **PASS** | Versioned `/v1`, DTO validation on every route, existing error shape and codes, pagination and filters, campaign rate limit, idempotency by database constraint rather than by check |
| 3 | Caching | **NOT DONE, deliberately** | The new reads are admin dashboards whose whole value is being current. A cached revenue figure that is five minutes stale is a figure somebody will quote. `PublicCache` stays on the public catalogue where it belongs |
| 4 | Security | **PASS** | Every new route checked from the wrong role, from a customer's token, from a vendor's and from none — in the spec and again over HTTP. Subjects resolved server-side from the path; nothing takes an owner from the body. No secrets logged: `redact()` plus the login rows that record *why* and never *what* |
| 5 | Frontend | **PARTIAL** | Reused components throughout, loading/error/empty states via `QueryView`, optimistic toggle with rollback, `null` never rendered as zero. **No browser-level test exists** — panel verdicts are typechecking, unit tests of pure logic, and the decorator-reading role test |
| 6 | Financial accuracy | **PASS** | Integer paise, `::bigint` before every sum, server-side derivation only, booking value / collected / refund / commission / vendor payable each reported separately with its basis named, no live transaction initiated |
| 7 | Testing | **PASS** | 61 unit/integration/API/authorization/negative/validation tests, 111 live HTTP checks, plus a concurrency and volume spec (simultaneous sends, overlapping detector runs, two admins closing one case, 3,000 bookings). No existing test was weakened — the two that changed now assert on the actions under test instead of on the whole log, which is a stronger assertion, and the reason is recorded |
| 8 | Code quality | **PASS** | `eslint` clean (three dead-code warnings in this phase's own files, found and removed), four `tsc --noEmit` clean, errors raised explicitly as `AppError`, no silent catch except the two documented `SAVEPOINT`/`23505` paths |
| 9 | Deployment safety | **PASS** | No environment variable changed, no secret committed, no production database touched, no history rewritten, no real payment operation |
| 10 | Final verification | **PASS** | This report, with the evidence above and the gaps in the section that follows |

## What this phase does not do

**The thresholds are untuned.** They are a documented starting point chosen so an ordinary customer
does not reach them, not a measurement. Somebody with real fraud data should revisit them, and the
panel says so where the numbers are shown.

**City service coverage is configured but not yet enforced.** An admin can set which categories a
city is open for, see it, and change it; the rows are stored and audited. **Nothing reads them back
yet** — `GET /v1/categories` is city-agnostic and publicly cached, and the customer app does not
pass a city to it. Enforcement means either a new parameter on a cached public endpoint or a change
to how discovery filters, and neither was something to ship untested at the end of a phase with the
regression already running. Recorded here rather than left to be discovered: today, coverage is a
record of intent, not a rule. (It is at least inert rather than wrong — no rows means every
category, so an unconfigured city behaves exactly as it did before.)

**Scheduled announcements are stored but not dispatched.** `scheduled_at` and the `scheduled` status
exist and a draft can carry a time, but nothing sends it automatically — a person presses send. The
brief said "schedule notifications if supported"; a timer that messages the whole platform
unattended was not something to add at the end of a phase.

**Delivery means "the push left this server."** `notifications.pushed_at` is what the recipients
table reports. Whether a phone with a dead token actually displayed it is not observable here, and
calling it "delivered" would be a number that gets quoted later.

**The panel still has no browser-level test.** Every panel verdict comes from typechecking, unit
tests of its pure logic, and the test that reads the backend's `@AdminRoles` decorators and fails if
the panel's role map disagrees.

**Still not run on a device.** As with every phase before it.
