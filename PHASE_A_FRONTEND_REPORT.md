# Phase A — Customer App frontend: Budget Planner and Event Checklist

**Date:** 2026-11-20 · **Scope:** the Customer App half of Phase A. The backend (16/16) was already
verified; this is the screens and their real API integration.

| Area | Verdict |
| --- | --- |
| BACKEND | **PASS** — 16/16 (`planning.spec.ts`) |
| FRONTEND | **PASS** — 2 screens, `tsc --noEmit` exit 0 |
| INTEGRATION | **PASS** — 10 screen tests against the real API surface |
| SECURITY | **PASS** — ownership enforced server-side; the screen offers only what the API accepts |
| REGRESSION | **PASS** — customer suite 174 passed, 0 failed |

---

## 1. Files changed

| File | Why |
| --- | --- |
| `apps/customer/src/app/event/[id]/budget.tsx` | new — budget overview, categories, expenses |
| `apps/customer/src/app/event/[id]/checklist.tsx` | new — checklist |
| `apps/customer/src/lib/api.ts` | 13 planning methods + 6 types |
| `apps/customer/src/lib/queryClient.ts` | `budget`, `expenses`, `checklist` keys |
| `packages/app-shared/src/i18n/en.json`, `hi.json` | `budget.*`, `checklist.*` |
| `apps/customer/src/test/mockApi.ts` | the new methods, so screens can be driven in tests |
| `apps/customer/src/test/planning.test.tsx` | new — 10 tests |

## 2. APIs integrated

`GET /v1/events/:id/budget` · `POST /v1/events/:id/budget/categories` ·
`PATCH|DELETE /v1/budget/categories/:id` · `GET|POST /v1/events/:id/expenses` ·
`PATCH|DELETE /v1/expenses/:id` · `GET /v1/events/:id/checklist` ·
`POST /v1/events/:id/checklist/starter` · `POST /v1/events/:id/tasks` ·
`PATCH|DELETE /v1/tasks/:id`

All authenticated, confirmed by asking the running server without a token:

```
/v1/events/:id/budget      -> 401
/v1/events/:id/checklist   -> 401
```

## 3. The financial rule, and how it is enforced rather than promised

The screen renders `actualPaise`, `estimatedPaise`, `paidPaise`, `pendingPaise`, `remainingPaise`
and `overBudget` exactly as the API computed them. **The expense list is never summed on the phone.**

A test makes that impossible to regress by accident: the mocked expense list deliberately contains a
single ₹0.01 line while the summary says ₹7,500. The screen must print **₹7,500** at the top and
**₹0.01** on the line. If anyone ever folds the list into the header, the header becomes ₹0.01 and
the test goes red.

Input is in rupees and converted once (`Math.round(n * 100)`); nothing but paise crosses the wire.

## 4. A correction worth recording

The first version of this screen hid **both** Edit and Delete on an expense that mirrors a booking.
That was wrong. Re-reading the contract:

| Action on a booking-linked line | Server |
| --- | --- |
| `PATCH {title}` / `{categoryId}` / `{note}` | **200 — supported** |
| `PATCH {estimatedPaise\|actualPaise\|paidPaise}` | 409 `EXPENSE_FROM_BOOKING` |
| `DELETE` | 404 |

So hiding Edit concealed a feature that works. It now shows for every line; only the three money
fields are locked, with `budget.fromBookingNote` saying why, and the request omits them entirely so
the 409 can never be provoked. **Delete is genuinely unavailable on those lines** — stated here as a
limitation rather than left as an invisible gap.

## 5. Tests — 10, all passing

| Test | What would break without it |
| --- | --- |
| server totals, list not summed | the header silently becoming the phone's arithmetic |
| "no budget" vs "nothing left" | `remainingPaise: null` rendering as ₹0 |
| over-budget amount | the overspend not being named |
| booking line: rename offered, delete not | concealing a working feature, or offering a 404 |
| locked line sends no money fields | a guaranteed 409 on save |
| error → retry | a dead screen on a failed request |
| checklist progress + overdue count | the phone's clock disagreeing with the server's reminders |
| starter list offered only when empty | overwriting a list someone wrote |
| optimistic tick | a tick that waits for the network |
| tick rolls back on failure | a tick the server never accepted staying on screen |

## 6. A harness bug found and fixed

Nine of the ten tests failed at first with empty screens. It was not the screens: dumping the
rendered tree showed `"1 of 2 done"`, `"₹7,500"` and the rest exactly as expected.

`expo-router`'s `renderRouter` settles asynchronously. **Without `await`, only the first render in a
file ever mounts** — every later one produces an empty tree. Every existing suite in the repo
already writes `await open()`; this one did not. Three characters, nine tests.

Audited the other suites for the same mistake: none call `renderApp`/`open()` unawaited, so nothing
else needed changing and no unrelated file was touched.

Three further failures were the tests' own fault, not the screens': `From a booking` is part of a
longer meta line (needed a substring match), the retry label is `Try again`, and the optimistic-tick
test's mock returned the *old* list on refetch, so `onSettled` immediately overwrote the optimistic
update. A real server returns the new state, and the mock now does too.

## 7. Not implemented / not tested

- **Setting the event's total budget** is not on this screen. `budgetPaise` lives on the event and
  is edited through the existing event form; the budget screen reads it and says so when it is
  unset. Adding a second place to edit it would create two sources of truth.
- **Category add/edit/delete has API methods but no UI yet** — the screen lists categories and
  totals them, and expenses can be filed under them, but creating one is not yet a control.
- **Receipt attachment** on an expense: not implemented (no API field).
- **Task reminders**: the column (`reminded_at`) and index exist; no sweep step sends them yet.
- **Not run on a device or emulator.** These are component tests against the real API *surface*,
  with the network mocked. No Customer App APK exists yet, so no screen has been touched by hand.
