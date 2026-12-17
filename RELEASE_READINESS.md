# EventSeva — release readiness

**Written:** 2026-11-30, at the end of Phase H — the last phase of the feature roadmap.

This file answers one question: **what stands between the code as it is today and real customers
using it?** It is not a summary of what was built; `FEATURE_AUDIT.md` and the eight phase reports do
that. It is the list of what is still missing, who can supply it, and what has and has not actually
been proved.

---

## 1. The honest one-line answer

**The backend is ready to be deployed and is not ready to be trusted with money.** Every feature in
the roadmap works against a running server and is covered by tests. Nothing has ever run on a
phone, no payment has ever been taken from a real card, and no push notification has ever been
delivered to a real device — all three for the same reason, which is that they need credentials and
decisions only the owner can provide.

---

## 2. What has actually been verified, and how

| Layer | How it was verified | Confidence |
| --- | --- | --- |
| Backend API | 51 spec files run against a real PostgreSQL built from the same migrations as production, plus eight live scripts driving a running server over HTTP | **High** — this is the layer that has been exercised hardest |
| Database rules | constraints and triggers tested by issuing the forbidden `UPDATE`/`DELETE`/`INSERT` directly, not by trusting the service layer | **High** |
| Admin panel | typechecking, unit tests of its pure logic, and a test that reads the backend's `@AdminRoles` decorators and fails if the panel's role map disagrees | **Medium** — no browser-level test exists |
| Partner app | 252 component tests against the real API surface with the network mocked | **Medium** — never run on a device |
| Customer app | 189 component tests, same approach | **Medium** — never run on a device |
| Payments | the provider-independent path, end to end, through a dev gateway | **Medium** — no real card has ever been charged |
| Push delivery | the dispatcher, the queue and the retry, with a fake sender | **Low** — no real device has received one |

### Current counts

| | |
| --- | --- |
| Backend | 51 suites · 727 tests (2 skipped) |
| Admin panel | 92 tests |
| Partner app | 252 tests |
| Customer app | 189 tests |
| Live API scripts (Phases C–H) | 111 + 74 + 91 + 43 + 44 + 41 checks over HTTP |
| Concurrency and volume | simultaneous sends, overlapping detector runs, two admins closing one case, dashboards over a few thousand bookings |
| `tsc --noEmit` | clean in all four apps |

---

## 3. Blocked on the owner

Nothing here can be finished by writing code. Each needs an account, a key or a decision.

| # | What | Needed for | Blocked on |
| --- | --- | --- | --- |
| 1 | `google-services.json` for both apps | push notifications reaching a phone at all | Firebase console. No fake credentials were created, deliberately — a plausible-looking file that silently fails is worse than none |
| 2 | An Expo account and `projectId` | producing an APK of either app | an Expo login |
| 3 | Release keystore SHA-256 + `assetlinks.json` on the domain | App Links: an SMS link opening the app instead of a browser | the keystore, and DNS access. The config is committed and inert until then |
| 4 | Razorpay live keys + explicit authorization | taking a real payment | a decision, not a key. Only the dev path has ever been used |
| 5 | A real SMS sender id and budget | OTPs reaching real phones at scale | the provider account |
| 6 | Admin accounts for real people | anybody but the developer using the panel | `pnpm create-admin`, run once per person, by somebody with the server's data key |

**Items 1–3 are the chain that has to be broken first.** Until an APK exists, no feature has been
seen through the actual mobile UI by anybody.

---

## 4. Known gaps, by phase

Carried forward from `progress.txt`; this is the same list, kept here so a release decision does not
require reading eight reports.

| Phase | What is missing |
| --- | --- |
| **E** | ~~No admin screen for the escalation queue~~ **closed 2026-12-13.** The queue, the evidence photos and the decision form are built; `under_review` is now set by taking a report up or writing on it; and the two charge paths are reconciled — a report's charge supersedes the counted return's for that line, and one the customer has already answered is refused rather than rewritten. Building it found that the queue's API had **never been reachable**: the controller stacked the customer/partner `AuthGuard` in front of `AdminGuard`, so every admin token got a 401 before the role guard ran. Remaining: a customer can now attach photos, but nothing displays *their* photos back to the vendor in the Partner app |
| **F** | ~~CSV export goes through the OS share sheet~~, ~~no recurring expenses~~, ~~`vendor_expenses.booking_id` is recorded and indexed but nothing reads it back~~ — all three **closed 2026-12-16/17**: the export is written as a file, `GET /v1/partner/finance/bookings/:id/profit` answers what one job came to, and monthly schedules write an ordinary expense row on their day. The Partner app's screens for the repeating costs landed the same day (`app/finance/recurring/`), so nothing in Phase F is now backend-only |
| **G** | Deciding a dispute does not move money by itself — somebody still raises the refund; no scheduled or bulk commission changes; a flat commission larger than the booking is capped silently rather than refused at publish time |
| **H** | Fraud thresholds are a documented starting point, never tuned against real fraud; ~~city service coverage is configured but nothing reads it back~~ **closed 2026-12-14** — `GET /v1/categories?cityId=` filters by it and vendor registration refuses a category the city is not open for (`CATEGORY_NOT_IN_CITY`); a city with no rows is still open for everything, and existing vendors are deliberately not evicted by a later change; scheduled announcements are stored but nothing dispatches them — a person presses send; "delivered" means the push left the server, which is all this system can observe |
| **All** | The panel has no browser-level test. Neither app has run on a device |

---

## 5. What would have to happen before taking real money

In order, because each depends on the last.

1. **Produce both APKs** (needs #1 and #2 above) and walk the three journeys on a real phone:
   book → accept → pay → handover → return; a vendor's day from the Partner app; and the admin panel
   in a real browser. Nothing in §2's "Medium" and "Low" rows moves until this happens.
2. **Take one real payment of ₹1** against live keys, confirm the webhook, then refund it — the
   whole reason the payment path is provider-independent is so this is a configuration change rather
   than a rewrite.
3. ~~Build the Phase E escalation screen~~ — **done 2026-12-13.** What is left of it is the same
   thing as everything else on this list: nobody has opened it in a browser against a real server.
4. **Create real admin accounts** and have somebody other than the developer approve one vendor end
   to end.
5. **Watch the fraud queue for a month without acting on it**, then tune the thresholds. They are
   deliberately loose; the cost of leaving them untuned is a queue nobody reads, and the cost of
   tightening them blind is worse.

---

## 6. What is deliberately not built

These are decisions, not omissions, and each is recorded in the phase report that made it:

* **No automatic action on a fraud score.** A rule-based score built on thresholds nobody has
  validated is a reason for a person to look. Blocking and suspension stay on their own routes with
  their own permissions (Phase H §1.1).
* **No API that grants or changes an admin role.** An endpoint that can turn a `verifier` into a
  `super` is a privilege-escalation surface this platform does not need. Roles are set by a CLI,
  which now leaves an audit row (Phase H §6.4).
* **No deletion of cities, categories or audit rows that anything points at.** Old bookings know
  where they happened and what was sold; deleting the row either breaks that or rewrites history
  (Phase H Modules 3, 4 and 6).
* **No real payout or refund initiated by any admin tool without explicit authorization.** Every
  phase's live script ends by reading Phase 3's rows back to prove nothing was invented.

---

## 7. Where the engineering standards are not fully met

The project's global standards apply to every phase. Three of them are not fully satisfied anywhere
in the codebase today, and no amount of further backend work closes them — they are the same three
blockers as §3, seen from the other side:

| Standard | Gap | What closes it |
| --- | --- | --- |
| §5 Frontend | No browser-level test exists for the admin panel, and neither app has run on a device. Component tests mock the network; they prove the screen renders what the API shape says, not that the API shape is what the server sends | An APK (§3 items 1–2) and one browser test run against a real server |
| §7 Testing — "performance under realistic load" | Tested at a few thousand rows in one suite (Phase H). Nothing has been tested at a year of real traffic, because there is no real traffic | Running it |
| §10 — "do not declare production-ready on compilation or mocked tests" | The backend clears this bar: live HTTP scripts against a running server, eight of them. **The two mobile apps do not** | §3 items 1–2 |

Stated here rather than in a phase report because they are not one phase's debt. Every phase from A
to H has shipped behind the same three doors.

## 8. Operational notes for whoever deploys this

* **Money is always integer paise.** Aggregates cast to `bigint` before summing — int4 stops at
  ₹2.14 crore.
* **Dates are India dates.** `day` columns are the event's day; timestamps are instants. The two
  accounting bases (event day vs the day money moved) are never mixed inside one figure.
* **`BOOKING_SWEEP_SEC=0` switches off every background sweep**, including the hourly fraud
  detector. It is how the test and verification harnesses stop background work racing their
  assertions; it must not be 0 in production.
* **Rate limits** (`AUTH_RATE_LIMIT_PER_MIN`, `RATE_LIMIT_PER_MIN`, `OTP_MAX_PER_IP_PER_*`) are
  raised by the verification scripts and must be left at their defaults in production.
* **`BANK_DETAILS_KEY` must match** between the API server and `pnpm create-admin`, or a 2FA secret
  written by one cannot be read by the other.
* **The audit log is append-only at the database level.** A migration that genuinely needs to
  rewrite history must drop the trigger, do it, and put it back — in a reviewed file.
* **Schema docs are generated**: `pnpm --filter @eventseva/backend db:docs` after every migration.
  `database/schema.sql` and `database/tables.md` are not hand-edited.
