# Phase G — Admin Business Operations & Financial Controls

**Date:** 2026-11-26 · **Scope:** the five things the team does that the apps cannot — verify a
vendor, set what the platform charges, settle an argument, decide a refund, and run the coupons.

| Area | Verdict |
| --- | --- |
| DATABASE | **PASS** — one migration; 7 tables, 2 append-only triggers, an exclusion constraint, 3 columns |
| MODULE 1 — KYC | **PASS** — approve, reject, **request information**, **suspend**, **reactivate**, with history |
| MODULE 2 — Commission | **PASS** — platform / category / vendor, percent or flat, with periods and a snapshot |
| MODULE 3 — Disputes | **PASS** — OPEN → UNDER_REVIEW → RESOLVED / REJECTED / ESCALATED, immutable history |
| MODULE 4 — Refunds | **PASS** — requests, eligibility, idempotency, one live request per booking |
| MODULE 5 — Coupons | **PASS** — cities, vendors, full edit, limits held under concurrency |
| MODULE 6 — Admin UI | **PASS** — 3 new screens, 2 upgraded, search / filters / paging / states |
| MODULE 7 — Security | **PASS** — existing RBAC and TOTP preserved; every route checked from the wrong role |
| MODULE 8 — Testing | **PASS** — backend 59/59, live API 74/74, panel 82/82 |
| PAYMENT PHASE 3 | **UNTOUCHED** — refunds go out through the path that already existed (verified, §8) |

---

## STEP 1 — The audit, and what it decided

Phase G is mostly about what was *already there*. The brief says to use the existing RBAC and
authorization architecture, and most of what it asks for turned out to be built:

| Already there | So Phase G does not rebuild it |
| --- | --- |
| `admin_users` + `AdminGuard` + `@AdminRoles` | four roles, a role check on **every request**, TOTP at login, and a step-up re-check for sensitive actions |
| `admin_audit_log` | who did what, with before/after. Every new action writes here |
| `vendors.status` + the approve / reject / hold routes | the state machine, the audit row, the Partner-app notification |
| `vendor_documents` + `privateDownloadUrl` | identity documents as **private** files, with a link only a verifier or super admin is handed, expiring in ten minutes |
| `coupons` + `coupon_redemptions` + `CouponsService` | the whole redemption path — including the `FOR UPDATE` on the coupon row that makes `max_uses` hold under concurrency, and a discount the server computes and the client never sends |
| `refunds` + `RefundsService` + `PAYMENT_GATEWAY` | the provider-independent outbound queue, with retries, reconciliation and no caller ever touching a gateway |
| `POST /v1/admin/bookings/:id/refund` | finance-only, 2FA-gated, capped at captured less already-refunded, with an optional vendor-payout deduction and its own cap |
| `booking_charges`, `damage_reports` | money already argued over by two parties, with evidence |
| `platform_settings.commission_percent` | one platform-wide rate |

So four gaps, and this phase is those four plus the panel screens for them.

---

## MODULE 1 — Vendor verification & KYC

Approve, reject and hold were there. Three things were added, and one of them is the only genuinely
new idea:

| | |
| --- | --- |
| **Request information** | **The new one.** "Send me the GST certificate" is not a rejection and not a suspension, and until now it could only be done by rejecting — which reads to the vendor as a no. The profile goes back to `draft`, which is the state they can edit and resubmit from, and `vendors.info_requested` records what was asked for, so the Partner app can say *"we need one more thing"* instead of *"you were turned down"*. Approving clears it, so a stale ask cannot linger |
| **Suspend** / **Reactivate** | land on the same statuses `hold` and `approve` already did. What they add is a name — the audit row and the sentence the vendor reads both say what was meant. A suspension still closes the bookings a customer was waiting on, exactly as a hold does |
| **Verification history** | was already there, from `admin_audit_log`, and now carries the three new actions |

**Security.** Only `verifier` (and `super`) decides; `support` can look and not act; `finance` is
refused outright. Identity documents stay private: the signed, ten-minute link is built only for a
verifier, and the storage key is stripped from every response — checked from the support role in
the tests, which gets the document's type and a `null` link.

---

## MODULE 2 — Commission management

The largest piece, because none of it existed. One number for the whole platform became:

| | |
| --- | --- |
| **Scope** | platform, category or vendor. The most specific wins: vendor → category → platform |
| **Kind** | a percentage, or a flat amount per booking |
| **A period** | `effective_from` and an optional `effective_to` |
| **History** | every rule ever published, with who published it and how many bookings it charged |

### The rule the whole module exists for

> *Historical transactions must not change when future commission rates change.*

Half of that was already true — `bookings.commission_paise` is written when the booking is made —
and it is made completely true in two ways:

1. the rate is resolved **once**, at creation, and the rule's id is stored on the booking
   (`bookings.commission_rule_id`);
2. the one path that re-prices a booking afterwards — an add-on approved, a quote filled in, before
   any payment — re-uses **that stored rule** rather than resolving again. A rate published this
   morning cannot reach a booking taken last night, even one still being edited.

Both halves are tested, and the live script proves it end to end: a booking at 20%, the rate closed
and replaced with 5%, and the first booking still says 20% *and* still points at the rule that
charged it.

### Three things a rate may not be

| | |
| --- | --- |
| **Overlapping** | two rates for one target over one period is an ambiguity, not a preference. An `EXCLUDE USING gist` constraint refuses it, so "which rate applied on 3 March" is a lookup rather than a judgement — and the refusal is tested from SQL as well as over HTTP |
| **Backdated** | a rate starting in the past would rewrite what a booking taken this morning *would have* been charged, and the history page would then show something that never happened |
| **Above the advance** | commission comes out of the advance; one larger than it makes a payout a negative number. `platform_settings` already refused that, and a rule has to refuse it too or the invariant has a door in it |

A rate is also never **edited**: the numbers on it are the reason money moved, so the only change a
rule allows is an end date.

**No rule at all** is the ordinary case on day one, and it prices exactly as before — from
`platform_settings`, with `commission_rule_id` left null. Bookings taken before this phase have no
rule to point at, and inventing one for them would be a worse record than none.

---

## MODULE 3 — Dispute management

`OPEN → UNDER_REVIEW → RESOLVED / REJECTED / ESCALATED`, with `ESCALATED` a stop on the way rather
than an end, and a decided case reopenable — because the alternative is a second file for one
argument.

**A dispute is not a second place for money.** Two kinds of argument already hold their own
amounts: a `booking_charges` row the customer marked `disputed`, and a Phase E `damage_reports` row
somebody escalated. A dispute **points at** one of those rather than copying it, and a partial
unique index allows one live case per charge and per report. Deciding records an outcome; money
still moves through the paths that already move it, each with its own authorization and its own cap.

| Asked for | |
| --- | --- |
| View / filter | status, kind, assignee, booking; open cases first, oldest first |
| Review booking details | the case carries the booking, the event, the vendor, the customer and the amounts |
| Customer / vendor evidence | both sides attach photos and statements, from their own apps |
| Internal notes | `dispute_events.internal` — **stripped in the query**, not by the caller, so a new route cannot forget |
| Request evidence | recorded on the case *and* sent to that side, or it is not a request |
| Resolve / escalate / record decisions | `decision` (customer / vendor / split / no fault) + a note both sides are told |

**Immutable decision history** is the database's promise, not the service's: `dispute_events` and
`dispute_evidence` raise on `UPDATE` and `DELETE`, and a resolved case without a decision is refused
by a CHECK. All three are tested by issuing the statements directly.

---

## MODULE 4 — Refund management

Refunding already worked and was not touched. What had no home was everything *before* it:
somebody asking.

**Approving a request calls the same `adminRefund`** the panel's manual button has always called —
same caps, same optional payout deduction, same audit row, same outbound queue. There is one place
where money leaves and one set of rules about it.

| The brief asks for | Where it actually lives |
| --- | --- |
| Validate against captured **minus previous refunds** | checked when the request is made, so the asker is told at once — and **again** inside `adminRefund`'s own transaction when it is approved. The second check is the one that counts: between asking and approving, a cancellation refund may have gone out |
| Prevent duplicate refunds | a partial unique index allows **one live request per booking**. Not a `SELECT` then an `INSERT`, which loses the race it exists to win |
| Idempotency | the caller's own key, unique across the table. A retried POST returns the request it already made, and the test sends the same key with a different amount to prove the first one is what comes back |
| Do not expose gateway secrets | nothing in this module touches a gateway. `PAYMENT_GATEWAY` is not injected into it |
| Do not execute real refunds without authorization | `finance` only, and a **fresh 2FA code**. A stale session gets a 403 and the request stays `pending` — tested |

One more rule that is not in the brief and should be: **only the team may take a refund off a
vendor's payout.** A vendor could otherwise ask for one to come out of their own, and — more to the
point — a customer could ask for it to come out of somebody else's.

---

## MODULE 5 — Coupons

Most of this was built and is load-bearing: the limits, the dates, the category, the server-computed
discount, and the `FOR UPDATE` that makes `max_uses` hold when two customers race for the last one.
Two restrictions had nowhere to live, and the edit form was narrower than the brief.

| | |
| --- | --- |
| **Cities** | `coupon_cities`, a join table rather than an array so a deleted city cannot leave a coupon pointing at nothing. The **event's** city decides, not the vendor's — a Diwali offer for Prayagraj is for weddings in Prayagraj, which is what a customer reading the banner understands it to mean |
| **Vendors** | `coupon_vendors`, the same way |
| **No rows means no restriction** | an empty list restricts *nothing* rather than everything. Each check is "has a list **and** this is not in it", so an unrestricted coupon is never refused by an empty table |
| **Full edit** | the amount, floor, ceiling, category, first-booking rule and both limits can now be changed. The **code** and the **discount type** still cannot: customers may already hold the code, and "10% off" turning into "₹10 off" is a different coupon wearing the same name |

Every redemption stores the discount it was given, so editing terms only ever affects redemptions
that have not happened yet.

**Concurrency** is tested the only way worth testing it: two customers, one `maxUses: 1` coupon,
both applies fired at once with `Promise.all`. Exactly one gets a 200 and the other a 409, and the
database is left with exactly one live redemption.

---

## MODULE 6 — Admin UI

| Screen | |
| --- | --- |
| **Commission rates** *(new)* | the rate list with what each points at and how many bookings it charged, a publish form with the three scopes, and "End now". A rate cannot be edited from here, because it cannot be edited at all |
| **Refund requests** *(new)* | the queue, with **"still refundable"** next to each amount — a request asked for on Monday can be overtaken by a refund on Tuesday, and an admin should see that before pressing Approve rather than after the API refuses |
| **Dispute cases** *(new, on the Disputes page)* | the queue with filters, and a case file with both sides' evidence, the whole history, internal notes, an evidence request and the decision. It sits **above** the existing disputed-charges table, which is where the money is still settled |
| **Vendors → one vendor** *(upgraded)* | "Ask for more information" deliberately sits apart from the red buttons: a verifier reaching for Reject when they need one more document is the mistake that placement prevents. Suspend and Reactivate appear only from the statuses they are legal from |
| **Coupons** *(upgraded)* | city and vendor restrictions as **checkboxes**, not a `<select multiple>` — a multi-select needs ctrl-click to add a second item and silently clears the rest if you miss it, which on a money form is a mistake nobody notices until a coupon stops working in a city it was meant for |

All five follow the panel's existing conventions: search and filters in the URL, paging, loading
skeletons, empty states, typed error text for every refusal the API can give, and a confirmation
dialog that names the action and what it will do.

**One new API route** was needed for the forms: `GET /v1/admin/lookup`. The category, city and
vendor lists all live behind roles that *own* them — cities and categories are super-only, the
vendor directory belongs to verifier and support — so a finance admin setting a rate or a coupon had
no way to choose one. The lookup returns **ids and names only**, for any signed-in admin, and leaves
those directories exactly where they are.

---

## MODULE 7 — Security

- **The existing RBAC and TOTP are untouched.** No role was added, no guard was weakened, and the
  step-up 2FA re-check is applied to the two new sensitive actions (publishing or ending a rate,
  approving a refund).
- **Permission on every API, never on the screen.** Every new route carries `@AdminRoles`, and the
  panel's role map is checked against the backend source by a test that reads the decorators
  (`api-roles.test.ts`) — so a screen that is visible to a role the API refuses is a failing test.
- **Least privilege**, concretely: finance cannot open a vendor's KYC file; verifier cannot read a
  rate, a dispute or a refund; support can read the refund queue but cannot approve one; a vendor's
  identity documents are handed to verifiers only.
- **IDOR**: no route takes a role from the body, and the three audiences have three separate
  controllers. A customer's booking is reached through `b.customer_id = <them>`, a vendor's through
  `v.user_id = <them>`; a stranger gets a 404, the same answer an id that was never real gets.
- **Audit logs** on every admin action added here, with before/after.
- **Transactions** for every financial state change, and a `SAVEPOINT` where a unique violation is
  an expected answer rather than a failure — see §7.1.
- **Rate limits** are the existing global ones; nothing here opts out of them.

---

## MODULE 8 — Testing

| | |
| --- | --- |
| `apps/backend/test/admin-commission.spec.ts` | **20 tests** |
| `apps/backend/test/admin-operations.spec.ts` | **39 tests** (KYC, disputes, refunds, coupons) |
| `apps/backend/scripts/verify-phase-g.sh` | **74 checks** over HTTP against a running server |
| `apps/admin` | **82 tests**, `tsc --noEmit` exit 0 |

**Regression, run clean after the last change:** backend **50 suites / 661 tests**, Partner **252**,
Customer **189**, Admin **82** — all green, all four `tsc --noEmit` exit 0.

Everything the brief lists is covered: unauthorized admin access, verifier and super-admin
permissions, vendor approval and rejection, commission changes **and historical consistency**,
dispute resolution, refund limits, duplicate refund requests, coupon expiration, coupon usage
limits, and concurrent coupon redemption.

### 8.1 What the tests found

**A read inside its own transaction found nothing.** `DisputesService` ended each mutation with
`this.get(...)`, which goes through the pool — so a call from *inside* an open transaction was a
different connection looking for a row that had not been committed, and every dispute action
answered 404 for something it had just created. Every method now returns the id from its transaction
and reads afterwards.

**A caught unique violation poisoned the transaction it was caught in.** In Postgres a failed
statement aborts the whole transaction, so the "return the request you already made" path in the
refund module would have failed with *current transaction is aborted* — a 500 for the one case the
code exists to handle gracefully. The insert now runs inside a `SAVEPOINT`.

**One Postgres parameter cannot be two types.** The `commission_deductions` reconciliation check
used `$1` as a uuid in its subqueries and as text in its select list; Postgres refused to deduce a
type and the endpoint 500'd.

**A new route quietly took over an old one.** The regression — not any Phase G test — caught it:
`invoices-reports.spec.ts` asked for `GET /v1/admin/disputes` and got back a page of case files
instead of the charges and inspections it expected. That path already meant something, and mounting
the new admin dispute controller on it shadowed the older route without a single error anywhere. The
two are genuinely different things — one is *the argument*, the other is *the money the argument is
about* — so the new one moved to `/v1/admin/dispute-cases`. The lesson is the reason the full suite
runs before a phase is called done: a route collision is invisible to the tests of the thing that
caused it.

**A constraint name collided with one Postgres generates.** `disputes_decision_check` is the name a
column-level `CHECK` on `decision` already takes, so the migration failed on its own second
constraint — caught on the first run, renamed to say what it checks.

---

## 8. Payment Phase 3, and what was touched

The live script ends by reading Phase 3's own rows back: the approved refund is a row in the
**existing queue**, no payout and no commission due were invented, and nothing in this phase calls a
gateway.

Files outside the new modules that were changed, and why:

| | |
| --- | --- |
| `bookings.service.ts`, `engine.service.ts` | resolve the commission rate once and store the rule id. The **base** each one charges on is unchanged — a slot booking's whole amount, an engine booking's subtotal before tax — because moving that would silently reprice every future booking, which is the one thing Module 2 exists to prevent |
| `booking.rules.ts` | `priceBooking` takes the commission in paise instead of a percent, since a rate can now be a flat amount. Its test moved with it |
| `coupons.service.ts` / `coupons.controller.ts` | the two new restrictions, checked at apply time where it matters |
| `admin.controller.ts` | the three new KYC decisions |
| `db-docs.ts` | the new tables grouped under Money and Support rather than falling into "Other" |
| admin panel | roles, nav, labels and the five screens |

---

## 9. What this phase does not do

Stated plainly, because an unstated gap reads as a claim:

- **A dispute decision does not move money by itself.** Deciding for the customer records that and
  tells both sides; somebody still raises the refund. That is deliberate — one place where money
  leaves — but it is a manual step and worth knowing.
- **No scheduled or bulk commission changes.** One rate at a time, published by hand.
- **Fixed commission is capped at the booking**, silently. A flat ₹5,000 fee on a ₹3,000 booking
  charges ₹3,000 rather than refusing the rule; the cap is tested, but an admin is not warned.
- **The coupon city rule uses the event's city.** For a vendor in one city serving an event in
  another, that is a judgement call, and it is documented rather than configurable.
- **No admin screen for the Phase E escalation queue** — still the gap Phase E recorded; dispute
  cases are a different table and do not close it.
- **Not run on a device**, and the panel has no browser-level test: every panel verdict is from
  typechecking, unit tests of its pure logic, and the role map being checked against the backend.

---

## 10. Running it

```bash
set -a && . apps/backend/.env && set +a
pnpm --filter @eventseva/backend migrate

pnpm --filter @eventseva/backend test
pnpm --filter @eventseva/admin test

pnpm --filter @eventseva/backend build
PORT=3100 \
  AUTH_RATE_LIMIT_PER_MIN=10000 RATE_LIMIT_PER_MIN=10000 \
  OTP_MAX_PER_IP_PER_HOUR=100 OTP_MAX_PER_IP_PER_DAY=100 \
  BOOKING_SWEEP_SEC=0 \
  node apps/backend/dist/main.js > /tmp/api.log 2>&1 &
API=http://localhost:3100 LOG=/tmp/api.log bash apps/backend/scripts/verify-phase-g.sh
```

The overrides are for the harness, not the feature — the same ones Phase F's script documents, and
the script says so in its header. Nothing in it tests rate limiting or the sweep.

Phase G is complete and independently verified. **Phase H — Admin Intelligence & Control** is next.
