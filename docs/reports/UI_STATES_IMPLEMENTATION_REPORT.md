# UI state system — implementation report

**Date:** 4 November 2026

## 1. What was already there

The brief said to inspect first and not duplicate. That inspection changed most of the plan:

| Platform | Empty | Loading | Offline | Error |
|---|---|---|---|---|
| Customer app | `States.tsx` `EmptyState` | `Loading`, `Skeleton.tsx` | `OfflineState`, `OfflineBanner.tsx` | `ErrorState` |
| Partner app | same components | same | same | same |
| Admin panel | `ui.tsx` `EmptyState`, `EmptyAction` | skeleton rows, `QueryView` | — | `QueryView` |
| **Website + vendor dashboard** | **none** | `.skeleton` CSS only | **none** | **none** |

Both Android apps already implement all four, drawn from `design/Empty.dc.html` and
`Offline.dc.html`. **Nothing was added to them.** The admin panel has equivalents for three of the
four. The gap was `apps/web` — which is both the customer website and the vendor dashboard.

The translations were already there too, and that is the more interesting finding: `offline.banner`
("No internet. Showing saved data."), `offline.back` ("You are back online. Updating…"),
`offline.stillOffline`, and **97 `errors.*` keys** covering every API code plus the HTTP-status
fallbacks. **No new error or offline strings were written.** They existed; the website simply could
not reach them.

## 2. The mapping that was locked inside one app

`errorText(t, e)` — the function that turns an error into a sentence, with the right numbers in it
— lived in `apps/customer/src/lib/errors.ts`. The website therefore had no mapping at all, and fell
back to a hardcoded English `'Something went wrong. Please try again.'` for anything that was not an
`ApiError` — which is exactly the network failures, and exactly when a Hindi reader most needs their
own language.

It is now shared, in two parts:

- `packages/app-shared/src/error-keys.ts` — **the decision**: which key, with which variables.
  Imports nothing, so it is testable under plain Node.
- `packages/app-shared/src/error-text.ts` — the glue: recognises an `ApiError`, formats money and
  dates.

The customer app keeps only what is its own (`PaymentError` → `payment.failed`) and delegates the
rest. One copy, four front ends.

## 3. Built for the website

| Component | File | Notes |
|---|---|---|
| `EmptyState` | `components/States.tsx` | Same props as the apps' — `icon`, `title`, `body`, `actions`, `tone`, `compact` |
| `ErrorState` | same | Shows the offline board for a network error; otherwise the translated sentence |
| `OfflineState` | same | |
| `Skeleton`, `CardSkeleton`, `GridSkeleton`, `RowsSkeleton` | same | `role="status" aria-busy`, sized to the content they replace |
| `OfflineBanner` | `components/OfflineBanner.tsx` | Mounted in the customer layout and the vendor shell |
| `isOffline`, `canRetry` | `States.tsx` | `canRetry` is false for 401/403/404/validation — UX.md §5: no Retry that cannot work |

### The offline banner, and the thing the brief was right about

> *Browser online status does not guarantee that the backend is reachable.*

`navigator.onLine` is true behind a captive portal, on a dead router, and when the API itself is
down. So the banner does not come off on the `online` event — it moves to a **checking** state and
probes the API's own `/health` through the proxy, backing off 2s → 4s → … → 30s, and only clears
when that answers.

**Nothing is retried automatically.** A booking or a payment is not idempotent from the outside and
repeating one because a network returned is how a customer gets charged twice. The banner offers a
manual retry; the idempotency key stays with the request that owns it
(`packages/app-shared/src/idempotency.ts`).

The dashboard probes `/papi/health` and the shop `/api/health`, so each side confirms the API *it*
talks to. Customer and vendor sessions are not mixed.

## 4. Verified in a real browser

Driven over the Chrome DevTools Protocol, with the network genuinely cut via
`Network.emulateNetworkConditions` — not simulated by setting a flag.

| Step | Observed |
|---|---|
| Offline | `📡 No internet. Showing saved data.` + **Try again**, `role="status" aria-live="polite"` |
| Browser reports online, **API still unreachable** | Banner **stays**, switches to `🔄 You are back online. Updating…` — the service is **not** declared back |
| API actually reachable | Banner removed |
| Search with no matches | `.state` renders, title **"No vendors found"**, action **"Clear filters"** |

Screenshots: `docs/reports/ui-audit/state-empty-390.png`, `state-offline-390.png`,
`state-reconnecting-390.png`.

## 5. Tests

| Suite | Result |
|---|---|
| `@eventseva/app-shared` | **32 pass, 0 fail** (17 at the start of the day) |
| `@eventseva/web` | 45 pass, 0 fail |
| `@eventseva/admin` | 77 pass, 0 fail |
| `@eventseva/customer` | 144 pass, 0 fail |
| `@eventseva/partner` | 146 pass, 0 fail |
| `pnpm -r lint` | clean, every workspace |
| Website production build | exit 0 |

9 new tests in `error-keys.test.ts`: every HTTP status maps to its own sentence; an unknown code
never reaches the screen as a code; **429 carries the server's Retry-After** (and a sane default
without one); counted errors keep their numbers; a quantity range picks between "between" and "at
least"; a coupon says *why*; an OTP limit says *when*.

A note on how that shape was reached: the first version imported `./api.ts` with an extension so
the test could load it. `pnpm -r lint` then failed in the **Partner app**, whose tsconfig does not
enable `allowImportingTsExtensions`. Splitting the decision into a leaf module fixed both — the
single-workspace lint I ran first would not have caught it.

## 6. Coverage — what is actually wired

**Wired and visually confirmed:** search no-results, offline banner (both sides of the site).

**Wired, not visually confirmed:** empty cart. The cart behind a logged-out session shows
"Log in to book" before reaching the empty branch, so the state was never rendered on screen here.

**Built but not yet wired to any screen:** `GridSkeleton`, `RowsSkeleton`, `CardSkeleton`,
`ErrorState`, `OfflineState`. The components exist and are typed and linted; no page uses them yet.

**Not done at all** — of the brief's empty-state list, these have no specific state and still show
whatever they showed before: no vendors in a category, no bookings, no upcoming events, no
notifications, no chat messages, no reviews, no saved vendors, no vendor services, no rental
inventory, no earnings, no admin records.

**Loading states:** none of the ten listed screens had a skeleton added. The components are there;
the wiring is not.

## 7. Known limitations

- **Both Android apps were not touched and not run.** No emulator, no device. They already have all
  four states; that is from reading their source, not from seeing them.
- **The admin panel was not changed.** It has its own `EmptyState`/`QueryView`; it has no offline
  banner, and one was not added.
- **No authenticated screen was seen.** Everything behind a login — cart with items, checkout,
  booking details, service builder, calendar, earnings, rental inventory, admin tables — was not
  rendered, so none of their states were verified.
- **Widths:** the four states were captured at 390px only. The 8-width sweep in `UI_UX_AUDIT.md`
  covers the pages, not these states.
- **Reduced motion** is honoured by CSS (`prefers-reduced-motion` stops the shimmer) but was not
  tested with the preference set.
- **Form-input preservation across an offline/online transition was not implemented or tested.**
- `errorMessage()` is still exported and still returns the untranslated fallback. `ErrorState` uses
  the translated `errorText`, but the call sites that use `errorMessage` directly were not migrated.

## 8. Files changed

```
packages/app-shared/src/error-keys.ts        new   the decision table, no imports
packages/app-shared/src/error-keys.test.ts   new   9 tests
packages/app-shared/src/error-text.ts        new   the glue
packages/app-shared/src/index.ts             exports it
apps/customer/src/lib/errors.ts              now delegates to the shared mapping
apps/web/src/components/States.tsx           new   empty / error / offline / skeletons
apps/web/src/components/OfflineBanner.tsx    new   with the API reachability probe
apps/web/src/app/(customer)/layout.tsx       mounts the banner
apps/web/src/app/partner/PartnerShell.tsx    mounts the banner (/papi probe)
apps/web/src/app/(customer)/search/SearchView.tsx   uses EmptyState
apps/web/src/app/(customer)/cart/CartView.tsx       uses EmptyState
apps/web/src/app/globals.css                 state, banner and skeleton styles
```

No backend, API, booking or payment logic was touched. No Cloudinary signing was touched. Nothing
is committed.

---

# Addendum — section F (UI/UX edge cases)

**Date:** 5 November 2026. Driven in a real browser over CDP unless the row says otherwise.

## F.1 The four states

| State | Where it now is |
|---|---|
| **Empty** | Search no-results ✓ · empty cart ✓ · **no bookings** (new) · **no notifications** (new) |
| **Loading** | **Bookings and notifications now show row skeletons** instead of the word "Loading" |
| **Offline** | Banner with disconnect / reconnect / API-confirmation — verified earlier |
| **Error** | `ErrorState` exists and is translated; **still not wired to a screen** |

Added this pass: `RowsSkeleton` on the bookings list and the notification feed, replacing
`<p>Loading</p>`; `EmptyState` for both, with a new `web.account.noBookingsBody` in English and
Hindi.

## F.2 Measured, with results

| Case | Result |
|---|---|
| **320 / 360 / 390 / 430 / 768 / 1024 / 1280 / 1440** | 72 English combinations, **0 overflow** (fixed earlier); **48 Hindi combinations, 0 overflow** |
| **Hindi / English text length** | Hindi verified actually rendering (`lang=hi`, Devanagari in the body), then swept at all 8 widths — nothing breaks out. Devanagari is longer and this was the likeliest place to find a break; there was none |
| **Long vendor names** | A 104-character business name **wraps** inside its card: page overflow 0, text does not escape the card |
| **Back button during checkout** | Correct. cart → back → `/search?category=dj` **with the filter intact** → back → `/` → forward → `/search?category=dj`. Filters live in the URL, not in component state, which is why this works |
| **Dialog outside click** | **Not applicable to the website** — it has no modal dialogs. The admin panel uses native `<dialog>`/`showModal`, so Esc and focus trapping come from the browser |
| **Dark / light theme** | **Not supported, consistently.** Both stylesheets declare `color-scheme: light` and neither has a `prefers-color-scheme` rule. The boards are light-only; this is the documented choice, not an oversight |
| **Browser refresh during form submission** | Typed text in the hero search is **lost** on refresh. React state, not persisted — see limitations |

## F.3 A false alarm worth recording

Driving the hero search by setting `input.value` and dispatching an `input` event produced
`/search` with the query missing, which looked like a real bug. It was not: React's value tracker
ignores a directly-assigned value, so the state never updated — an artifact of how the test typed,
not of the page.

Re-driven with real input (`Input.dispatchMouseEvent` to focus, `Input.insertText` to type,
a real click on the button): **`/search?q=dhol`**, correct. The category select likewise.

That is the first end-to-end user interaction verified anywhere in this project — a real click,
real keystrokes, real navigation.

## F.4 Not done

- **Keyboard covering the button on a phone.** Needs a device or `visualViewport` emulation; not
  attempted. This is the one F case most likely to still hold a defect, because the Search button
  is absolutely positioned near the bottom of the card.
- **Multiple tabs, login/logout.** Needs two sessions; not driven. The cookies are httpOnly and
  shared across tabs, so a logout in one tab leaves the other showing a logged-in header until it
  next fetches — likely a real rough edge, **unverified**.
- **Pending actions while offline** are not queued; the banner offers a manual retry and nothing is
  replayed automatically, which is deliberate for bookings and payments.
- **Form input preservation across refresh** is not implemented.
- **`ErrorState` is still not used by any screen.**
- Loading skeletons: wired on two screens, still absent on the other eight the brief lists.
- Everything behind a login is still unverified — the bookings and notification states added here
  were wired and typechecked but **never rendered on screen**.

## F.5 Verification

`@eventseva/app-shared` 37 pass · `@eventseva/web` 55 pass · website lint clean · production build
exit 0.
