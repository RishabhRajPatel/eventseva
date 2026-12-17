# Phase B — Customer App frontend: Vendor Comparison and Wedding Inspiration

**Date:** 2026-11-20 · **Scope:** the Customer App half of Phase B. The backend (17/17) was already
verified; this is the screens and their real API integration.

| Area | Verdict |
| --- | --- |
| BACKEND | **PASS** — 17/17 (`discovery.spec.ts`) |
| FRONTEND | **PASS** — 3 screens + 1 store, `tsc --noEmit` exit 0 |
| INTEGRATION | **PASS** — 18 screen tests against the real API surface |
| SECURITY | **PASS** — drafts unreachable from the app; saves are per-customer; comparison holds nothing |
| REGRESSION | **PASS** — customer suite 174 passed, 0 failed |

---

## 1. Files changed

| File | Why |
| --- | --- |
| `apps/customer/src/app/compare.tsx` | new — vendor comparison |
| `apps/customer/src/app/inspiration/index.tsx` | new — gallery |
| `apps/customer/src/app/inspiration/saved.tsx` | new — saved ideas and notes |
| `apps/customer/src/lib/compare.ts` | new — the selection, in memory |
| `apps/customer/src/lib/api.ts` | 7 discovery methods + 5 types |
| `apps/customer/src/lib/queryClient.ts` | `compare`, `inspiration*`, `savedInspiration` keys |
| `packages/app-shared/src/i18n/en.json`, `hi.json` | `compare.*`, `inspiration.*` |
| `apps/customer/src/test/discovery.test.tsx` | new — 18 tests |

## 2. APIs integrated, with their authentication checked individually

Asked of the running server **without a token**, rather than assumed:

```
/v1/compare/vendors?ids=…    -> 200   public  → { auth: false }
/v1/inspiration              -> 200   public  → { auth: false }
/v1/inspiration/categories   -> 200   public  → { auth: false }
/v1/inspiration/<uuid>       -> 404   public, and no published row with that id
/v1/me/inspiration           -> 401   protected → normal auth
```

The 404 on the single item matters: it is *reached* rather than refused, and a draft answers
identically to a picture that does not exist.

**Favourites reuse the existing `useShortlist` hook and `/v1/shortlist`.** No second favourites
feature and no second table — `shortlists` already has a composite primary key, so a duplicate save
is impossible at the database level.

## 3. The comparison's three states

The whole value of this screen is one column, and collapsing its states is how a customer ends up
at a vendor who was never free:

| `available` | Shown as |
| --- | --- |
| `true` | **Free** — success colour, tick |
| `false` | **Already booked** — warning colour, cross |
| `null` | **"Pick a date to check"** — muted, question mark |

`null` is never rendered as free. The request itself carries no date until one has been typed in
full, because a half-typed date would make every vendor look unavailable.

**Looking is not holding.** The API returns `reserved: false`; the screen prints that promise in
words next to `checkedAt`, and a test asserts that pressing through a date and slot calls
**none** of `createBooking`, `requestRental` or `quote`.

Vendors that no longer resolve are **named** (`missing`), not dropped — the app can say "this vendor
is no longer available" instead of quietly showing three of four columns.

The selection lives in `lib/compare.ts`, module-level, so it survives walking to a vendor page and
back; it is deliberately not stored server-side.

## 4. Draft protection

The gallery screen has **no way to ask for a draft**: no such parameter exists in any request it
makes, and a test asserts the request object carries neither `isPublished` nor `draft`. The server
is the real guard (`WHERE i.is_published`), and the backend suite checks all three customer paths —
list, single item and *save* — against an unpublished picture. The save path was the one that could
have been a side door.

## 5. Tests — 18, all passing

**Comparison (8):** empty state asks for nothing · price, rating, items and the verified badge for
two vendors side by side · "not asked" kept apart from free · free vs taken once a date is given ·
date and slot sent, and nothing that could reserve called · the "holds nothing" notice and
`Checked at` · missing vendors named · removal.

**Gallery (6):** renders what came back and asks only for published · category filter · **debounced
search** (one request for a word, not one per keystroke) · no-results naming what was searched ·
save · retry on failure.

**Saved (4):** shows the keeper's own note · writes a note · removes · empty state.

## 6. Three selector mistakes, all mine

`24` matched two vendors (both carried the same count — the second now carries 9, which is more
useful anyway); `Event date` labels both the section and the button inside it; `Verified` appears
once per vendor, so the assertion should have been `getAllByText(...).toHaveLength(2)`. Worth
recording because each looked like a screen bug for a moment and was not.

## 7. Not implemented / not tested

- **Pagination is not wired to a second page.** The API returns `hasMore` and the list is set up for
  it (`onEndReachedThreshold`), but no `onEndReached` handler fetches page 2 yet. The first page of
  24 is all a customer can currently reach.
- **No inspiration detail screen.** `api.inspirationItem` exists and the endpoint is verified, but
  cards do not open a full view; saving happens from the card.
- **Adding vendors to the comparison from search is not wired.** `compare.add()` is exported and
  tested, but the vendor cards in search do not yet show a "compare" control, so today the list can
  only be built programmatically.
- **Admin content management screens are not built.** The API exists and is super-admin-only
  (verified: verifier, support and finance all get 403); the Admin Panel has no page for it yet.
- **Distance** renders only when the caller passes `lat`/`lng`; the screen does not yet pass the
  event's venue, so the column is always absent in practice.
- **Not run on a device or emulator** — component tests with the network mocked. No APK exists yet.
