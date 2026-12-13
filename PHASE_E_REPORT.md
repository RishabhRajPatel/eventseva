# Phase E — Damage, Missing Items & Repair Management

**Date:** 2026-11-23 · **Scope:** what happened to a rental item between leaving the yard and coming
back — what broke, what never returned, whose fault (if anyone's), what it cost to put right, and
the argument about all of it.

| Area | Verdict |
| --- | --- |
| DATABASE | **PASS** — one migration; three tables, two append-only triggers, the "before" on a dispatch |
| BACKEND | **PASS** — 27/27 (`damage.spec.ts`) |
| LIVE API | **PASS** — 43/43 against a running server, nothing stubbed |
| FRONTEND | **PASS** — 3 new Partner screens + 2 panels, 19 Partner tests + 8 Customer tests, `tsc` exit 0 |
| SECURITY | **PASS** — evidence cannot be rewritten even from SQL; a rival vendor and another customer get 404 everywhere |
| REGRESSION | **PASS** — backend 550, Partner 211, Customer 189, all passing |

---

## 1. The audit first (STEP 1), and what it decided

The brief says not to duplicate existing inventory or payment functionality. Reading the existing
code first is what makes that possible, and most of what Phase E needed was already there:

| Already there | So Phase E did not rebuild it |
| --- | --- |
| `inventory_movements` — the ledger, with the bucket a move touched and that bucket either side of it | damage, repair, maintenance and write-off are already movements |
| `booking_lines.damaged_qty / missing_qty / returned_qty` | the counts taken at the return |
| `booking_inspections` — the step record with photos and the customer's coded acknowledgement | the dispatch and return records |
| **`booking_charges`** — proposed → accepted / disputed / waived / resolved, with evidence and an admin decision | **STEP 8's auditable financial record.** It already debits nobody. Damage charges keep using it |
| `inventory_items.condition`, and the stock actions that move units between buckets | **STEP 6's stock transitions** |
| `CloudinaryService` folder-scoped, signature-checked uploads | **"validate image uploads"** |

What was genuinely missing is the thing between *"3 chairs came back broken"* and *"the yard has 3
fewer good chairs"*: **why**, **whose fault**, **what it costs**, and a place for the two sides to
argue it out.

### 1.1 The one thing the audit found that had to change

The existing return flow creates a `damage` or `missing` charge **automatically** from the counted
return. For damage that is reasonable — the vendor counted it, at rates agreed in the booking.

For a missing item, STEP 5 is explicit: *do not automatically assign liability to the customer.* A
chair that did not come back may have been taken by a guest, left behind by the vendor's own driver,
or never loaded at all. So a Phase E report starts at `undetermined` and **no code path anywhere
moves it off that by itself** — a person does, and writes down why. The existing return charge is
untouched (removing it would be a change to Phase 3's money, which this phase must not disturb); what
Phase E adds is the record that can *waive* it when somebody decides the customer was not answerable.

## 2. What was built

### Database — `20261122000001_damage_reports.sql`

| | |
| --- | --- |
| `booking_lines.dispatch_condition`, `.dispatch_note` | **the "before"** — see §3 |
| `damage_reports` | one incident: kind, qty, category, description, before/after condition, estimated and actual cost, the two counts behind a missing claim, responsible party, resolution, repair status, lifecycle status, and the charge it raised |
| `damage_evidence` | photos and statements, **append-only** |
| `damage_report_events` | the whole history, **append-only** |

Six constraints the service cannot talk its way around — a missing report carries the two counts it
is the difference between; "repaired" and the moment it happened are one fact; so are "resolved" and
`resolved_at`; nothing is repaired that was never broken. Six partial indexes, each carrying only
the rows a particular screen reads (a vendor's open queue, the admin's escalations, repairs still to
finish).

**One table, not two.** A damage report and a missing-item investigation differ in three columns —
not in their lifecycle, their evidence, their history, or who may see them. Two tables would have
been the same table twice.

### 2.1 The part that makes "immutable history" true

> "Prevent evidence replacement without history" and "preserve immutable audit history" are not
> promises a service can keep on its own. A service is one `UPDATE` away from breaking them, and the
> first time anyone did, the row would simply change and nothing would say it had.

So the database refuses:

```sql
CREATE TRIGGER damage_evidence_append_only
  BEFORE UPDATE OR DELETE ON damage_evidence
  FOR EACH ROW EXECUTE FUNCTION damage_append_only();   -- RAISE EXCEPTION
```

A trigger that **raises** rather than a rule that silently does nothing: a caller trying to rewrite
evidence gets an error it cannot miss, not a success and no change. Both the backend spec and the
live run prove it by issuing the `UPDATE` and the `DELETE` directly and watching them fail.

### Backend — `damage.service.ts`, `damage.controller.ts`

| Who | Routes |
| --- | --- |
| Vendor | `GET/POST /v1/partner/damage-reports[…]`, `/bookings/:id/damage-reports`, `PATCH`, and `POST :id/{evidence,comment,repair,charge,resolve,escalate,withdraw}` |
| Customer | `GET /v1/bookings/:id/damage-reports[/:id]`, `POST :id/{evidence,comment,respond,escalate}` |
| Admin | `GET /v1/admin/damage-reports`, `POST :id/{comment,decide}` |

### Frontend

- **Partner**: `damage/index` (the queue), `damage/[id]` (one report: evidence, history, repair,
  charge, closing it), `damage/new` (the form), plus `DamagePanel` on the booking screen.
- **Customer**: `DamageSection` on the booking screen — see the claim, see the "before", add their
  own account, accept or dispute.

## 3. The nine STEPs

### STEP 2 — what the item was like when it left ✅

The return already recorded what came back. **Nothing recorded what went out**, so every argument
about a scratch started with one side's memory against the other's.

`dispatch` now takes a `condition` and a `defects` note per line, written **once**:

```sql
dispatch_condition = COALESCE(dispatch_condition, $3)
```

A later dispatch of the same line cannot overwrite it — the "before" a damage report is argued
against must not move after the fact. A report then takes its `conditionBefore` from that record
rather than from whatever the vendor types weeks later, and the customer sees it too.

### STEP 3 — the return inspection ✅

Dispatched vs returned, the condition back, photos, missing, damaged, and what needs mending. The
counts are the existing return flow's; Phase E adds the per-incident detail on top rather than a
second count beside it.

### STEP 4 — the report ✅

Booking, vendor, item, quantity, category (eleven of them), description, before and after photos,
estimated **and** actual cost, supporting evidence, and status.

### STEP 5 — missing items ✅

Expected, returned, missing, investigation status, resolution, responsible party. The party starts
`undetermined`; `no_fault` exists because sometimes nobody is to blame — *a tent pole that failed
from age is the vendor's own wear, not anyone's carelessness.* A test and the live run both assert a
fresh report blames nobody.

### STEP 6 — repair ✅

`not_required → requested → in_progress → repaired`, or `written_off`, with the expense recorded on
the step that finishes it. Finishing a repair calls `StockService` **in the same transaction**:

> Done in two transactions they can come apart — a report marked repaired with the chairs still
> counted as broken, or the reverse.

That required one small change to shared code: `StockService.move` was split so its body can run in
a caller's transaction (`moveIn`). The alternative was writing the stock arithmetic, the pool lock
and the ledger rows out a second time, which is exactly what the brief forbids.

Damaged and maintenance stock stay out of the bookable pool throughout, because Phase C's arithmetic
decides that and nothing here bypasses it. The live run checks the chairs are *still* unavailable
mid-repair and back at 98/98/0 after.

### STEP 7 — the dispute ✅

Both sides submit evidence (photos from their **own** upload folder, or a written statement), both
comment, the customer accepts or disputes, either side escalates. Once escalated the vendor **cannot
close it** — `REPORT_ESCALATED`, because escalation that the other party can overrule is theatre.
The complete history is on every report.

### STEP 8 — money, prepared and never taken ✅

`POST /damage-reports/:id/charge` creates a `booking_charges` row. Three things it deliberately is
not:

- **Not automatic** — a report never raises a charge by existing.
- **Not unbounded** — capped at the per-unit rate **agreed in the booking**, the same rule the return
  count applies. Less is allowed; inventing a number after the event is not.
- **Not repeatable** — one report, at most one charge.

Nothing is debited and no gateway is touched. And when a report is closed against anyone *other*
than the customer, the charge it raised is waived — not because money moves, but because a charge
left `proposed` against someone found not responsible goes on counting against them in every total
that reads it.

### STEP 9 — all eleven scenarios ✅

| Asked for | Covered by |
| --- | --- |
| Normal return | a clean return has nothing to report (`NOTHING_COUNTED`) |
| Partial return | 15 back / 3 broken / 2 short, each reportable only for its own count |
| Damaged return | end to end: report → charge → repair → back in stock |
| Missing item | the two counts, `undetermined`, and a person settling it |
| Incorrect quantities | more than counted → 409; negative, zero and fractional → 400 |
| Duplicate reports | three reports of one are fine, a fourth is not — however they are split |
| Photo upload failure | a forged signature over someone else's folder → 403 `UPLOAD_INVALID`, both sides |
| Disputed damage | comment, dispute, escalate, and the vendor locked out of closing it |
| Repair completion | requested → in progress → repaired, with the expense |
| Inventory restoration | 98/98/0, and the ledger row that says how |
| Unauthorized evidence access | a rival vendor, another customer, a customer on vendor routes, no token |

## 4. The guard worth reading

A line that came back with three broken chairs may carry **one report for three or three reports for
one. What it may not carry is four** — however the reports are split, and however many times the
button is pressed:

```ts
const already = /* sum(qty) of every non-withdrawn report on this line, of this kind */;
if (body.qty > counted - already) throw ALREADY_REPORTED;
```

Taken inside the transaction, against a locked line. Without it a vendor could open a report per
glance at the pile and charge for nine chairs that were never broken — and **each charge would look
perfectly ordinary on its own**. Together with one-charge-per-report, that is what "avoid duplicate
damage charges" means here. A withdrawn report gives its units back, because it is no longer
claiming them.

## 5. Tests

### Backend — 27, all passing

Every scenario that moves stock ends by asserting the yard's five numbers still add up, read from
the database rather than from the API's own answer.

### Live API — 43/43, nothing stubbed

`apps/backend/scripts/verify-phase-e.sh`, against a real server on `:3100` with real OTP logins for
a vendor, a customer, a rival vendor and another customer.

```
== opening a report (STEP 4) ==
  PASS  carries the condition it left in (used)
  PASS  and the defect already noted (One leg already wobbly)
  PASS  nobody is answerable yet (undetermined)
  PASS  and no money has been asked for ()
== evidence is added, never replaced ==
  PASS  an UPDATE straight from SQL is refused (ERROR)
  PASS  a DELETE too (ERROR)
  PASS  and it still says what it said (They were cracked when they arrived.)
== the repair, and the stock behind it (STEP 6) ==
  PASS  still out of the bookable pool while it is mended (95)
  PASS  and the chairs are back in the yard (98/98/0)
  PASS  the ledger says how they got there (1)

RESULT: 43 passed, 0 failed
```

Three of the script's own expectations were wrong and were corrected rather than the server: three
short when two were counted is **409** (the ceiling, not a validation error); the rate ceiling has to
be tested on a report that has no charge yet, or it only ever hits `CHARGE_EXISTS` first; and the
history legitimately carries the vendor's charge event between the opening and the customer's reply.

### Partner — 19 new, 211 total · Customer — 8 new, 189 total

The ones worth keeping:

- Nothing preselects who is to blame: the close form arrives with no party chosen and its button
  disabled.
- The customer's section says *"No money has been asked for"* when there is no charge, and
  *"Nothing has been taken"* when there is.
- A closed report offers the customer no reply, because there is nothing left to answer.
- `CHARGE_EXISTS` from the server is shown **as it came**.

The Partner tests are split across three files on purpose. Under this React Native renderer, driving
a form through several presses leaves act() scopes that the next render cannot recover from — run
together, the interaction tests leave the read-only screens unable to mount at all. Three files mean
three module registries, and every test stays honest without any of them papering over the others.
For the same reason the report form has one submit test rather than two; the refusal path it would
have duplicated is asserted directly against `checkReport` and `remainingToReport`, and through the
note that tells the vendor how many are left.

## 6. Regression

| Suite | Result |
| --- | --- |
| Backend (47 files) | **550 passed**, 2 skipped, 0 failed |
| Partner App | **211 passed** |
| Customer App | **189 passed** |
| `tsc --noEmit` | backend, partner, customer, app-shared — all exit 0 |

Payment Phase 3, booking, handover and the Phase D delivery work are untouched: Phase E adds three
tables and a module, reuses `booking_charges` for money, and calls `StockService` for stock. The one
shared change is `StockService.move` being split into `move` + `moveIn` — same code, same locks, same
ledger rows, now composable into a caller's transaction.

One test file needed a line: `i18n.test.ts`'s "Hindi is written in Devanagari" guard flagged
`damage.qtyOf` (`"{{n}} {{kind}}"`). It is two interpolations — there is no Hindi in it to write — so
it joins the existing allowlist beside `delivery.between`.

`database/schema.sql` and `tables.md` were regenerated; they had been stale since Phase D.

## 7. Not implemented / not tested

- **No admin screen.** The admin routes exist, are role-guarded and are covered by the backend spec,
  but the admin panel (`apps/admin`) has no damage queue yet. An escalated report is reachable by
  API only. This is the largest gap in the phase.
- **Not run on a device or emulator.** No APK exists for either app, so every frontend verdict is
  from component tests against the real API surface with the network mocked — the same gap Phases
  A–D carry.
- **Photos are recorded, not displayed.** Evidence rows carry their Cloudinary public id and both
  apps list what is attached and who added it, but neither renders the image yet.
- **The repair expense does not reach the vendor's books.** `actual_cost_paise` is on the report; it
  is not yet an expense line in earnings. That is Phase F's subject.
- **`under_review` is never set by anything.** It is in the status list and the labels, but no route
  moves a report into it; reports go from `open` straight to the customer's answer.
- **A customer cannot attach a photo from the app.** The API accepts customer photos from their own
  folder and the backend spec covers it; the customer screen offers a written statement only.
- **The existing automatic return charge is unchanged.** A counted return still raises its own
  `damage`/`missing` charge, so a vendor who then also raises one from a report would be asking
  twice. The report's charge is capped and single, but the two paths are not yet reconciled —
  flagged here rather than left to be discovered.
- **The OTP per-IP hourly cap had to be cleared** between live runs, as in Phases C and D. The guard
  fired correctly and was not weakened.

## 8. Files

| New | |
| --- | --- |
| `database/migrations/20261122000001_damage_reports.sql` | 185 lines |
| `apps/backend/src/damage/damage.service.ts` | 634 |
| `apps/backend/src/damage/damage.controller.ts` | 242 |
| `apps/backend/test/damage.spec.ts` | 485 |
| `apps/backend/scripts/verify-phase-e.sh` | 170 |
| `apps/partner/src/lib/damage.ts` | 135 |
| `apps/partner/src/app/damage/{index,[id],new}.tsx` | 3 screens |
| `apps/partner/src/components/DamagePanel.tsx` | |
| `apps/partner/src/__tests__/damage{,-actions,-form}.test.tsx` | 19 tests |
| `apps/customer/src/components/DamageSection.tsx` | 180 |
| `apps/customer/src/test/damage.test.tsx` | 8 tests |

| Changed | Why |
| --- | --- |
| `apps/backend/src/inventory/stock.service.ts` | `move` split into `move` + `moveIn`, so a repair and its stock move share one transaction |
| `apps/backend/src/inventory/fulfilment.service.ts` | the dispatch records the condition the units left in |
| `apps/backend/src/inventory/inventory.controller.ts`, `delivery/delivery.controller.ts` | `condition` and `defects` on a dispatch line |
| `apps/backend/src/media/cloudinary.service.ts` | `customerEvidenceIds` — the customer's own folder, checked the same way the vendor's is |
| `apps/backend/src/app.module.ts` | `DamageService` and its three controllers |
| `apps/partner/src/components/BookingDetail.tsx`, `app/(tabs)/profile.tsx` | the two ways in |
| `apps/customer/src/lib/api.ts`, `app/booking/[id].tsx`, `test/mockApi.ts` | the customer's section |
| `packages/app-shared/src/types.ts` | `DamageReport`, `DamageEvidence`, `DamageEvent`, and their unions |
| `packages/app-shared/src/i18n/*.json` | `damage.*` in English and Hindi, both apps |
| `apps/customer/src/i18n/i18n.test.ts` | one allowlist entry — see §6 |
| `database/schema.sql`, `tables.md` | regenerated |
