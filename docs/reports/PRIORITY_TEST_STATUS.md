# Priority test status

**Date:** 5 November 2026

Where each item on the P0/P1/P2 list actually stands, and — the column that matters — **how** it was
established. "Read" means from source; "driven" means a real browser did it.

## P0 — release blockers

| Item | Status | How |
|---|---|---|
| Login / session security | **Partly done** | Tokens are httpOnly and never reach JS — read and confirmed in the browser (only the cart is in `localStorage`). The proxy's blocklist on token-returning routes has tests. **Not driven:** an actual login, session expiry, logout, multi-tab |
| Duplicate booking prevention | **Defect found and fixed** | The idempotency key was minted per attempt, so the header protected nothing; a retry after a timeout made a second booking. One key per request now, 6 tests. **Not observed** against a real double click |
| Payment failure / success | **Partly done** | `pay()`/`payDev()` now take a synchronous guard — a double payment was the worst case. **Razorpay has still never been contacted**, so no real success, failure or webhook path was exercised |
| Booking price mismatch | **Read, not driven** | Both call sites catch `PRICE_CHANGED`, drop the stale price and re-quote. The backend enforces it (`cross-platform.spec.ts`). No browser ran it |
| Vendor / customer authorization | **Driven** | `/partner/*`, `/account/bookings/<uuid>`, `/checkout/<uuid>` and six admin routes all show a log-in prompt with **no data rendered**. **Not tested:** one vendor against another vendor's data |
| Rental inventory conflicts | **Backend only** | `NOT_AVAILABLE` and its count are translated and the backend has specs. The frontend path was not driven |
| Upload security | **Done, including against the real service** | The format and folder are *inside* the signature and Cloudinary itself refused a re-aimed one with 401. 34 tests cover tampering, cancel, failure and concurrency |

## P1 — must test

| Item | Status | How |
|---|---|---|
| Network disconnect / reconnect | **Done** | Network genuinely cut over CDP. Banner appears; on a false "online" it stays and says it is checking; it clears only when the API answers |
| **Form validation** | **Done — one deviation found** | See below |
| Cancellation / refund | **Not tested** | Backend specs exist across 14 files; no frontend path driven |
| Vendor availability changes | **Read only** | `DATE_BLOCKED`, `CLOSED_THAT_DAY`, `DAY_FULL`, `DURING_BREAK` all translated. Not driven |
| Retry and loading states | **Partly done** | Skeletons on bookings and notifications; the other eight screens still have none. `ErrorState` exists but **no screen uses it**, so Retry is untested in place |
| Mobile responsiveness | **Done** | 72 English + 48 Hindi page×width combinations at 320–1440: **zero horizontal overflow** after one fix |

### The form-validation finding

The login form does everything UX.md §3 asks **except one thing**. Empty submit and an invalid
number both give `aria-invalid="true"`, an `aria-describedby` pointing at the message, and a clear
sentence; the submit button stays enabled so pressing it reveals the error. The field is autofocused.

But there is **no validation on leaving the field**. Typing `12345`, then moving focus away, shows
nothing: no message, `aria-invalid` still `null`. UX.md §3:

> **Forms:** Validate as the user leaves a field, and again on submit.

Only the second half happens. **Found, not fixed** — the rule covers every form on the site, and
fixing only the login form would make the behaviour inconsistent rather than correct.

Also noted: `<input type="tel">` accepts letters (`abcdefghij` stays in the field). That is how
`type="tel"` is specified — it does not restrict characters — and submitting gives the right error,
so it is not a defect, only a place where blur validation would help sooner.

## P2 — quality

| Item | Status | How |
|---|---|---|
| Animation glitches | **Not looked at** | |
| Skeleton consistency | **Partly** | Two screens use `RowsSkeleton`; the rest show nothing or text |
| Long text overflow | **Done** | A 104-character vendor name wraps inside its card; page overflow 0 |
| Localization | **Done** | **101/101 error keys present in both languages**, with a test that also catches bundle drift, untranslated placeholders, and Hindi that is secretly English. Hindi verified actually rendering, then swept at all 8 widths |
| **Keyboard navigation** | **Done** | Tab order on the home page: skip link → wordmark → nav → language → category strip, in that order. **Every focused element has a visible focus ring — zero without.** The skip link is the first stop and becomes visible when focused |
| Accessibility | **Partly** | Per page: exactly one `h1`, `lang` set, **0 controls without an accessible name, 0 images without `alt`**. Header tap targets raised from 40px to 44px. **Not tested:** screen reader output, reduced-motion, keyboard traps in the upload queue |

## What would change these answers

Three things block most of the remaining rows, and they are the same three as in every report this
week:

1. **No session.** Everything behind a login — checkout, booking details, cancellation, the vendor
   dashboard's screens, the admin tables — has never been rendered.
2. **No Razorpay.** Five P0/P1 rows depend on it.
3. **No Android device or emulator.** Two of the five platforms are untested entirely.

The CDP driver built for this work can click, type, cut the network and read computed styles — it
found the form-validation gap and confirmed the keyboard order. Pointing it at a logged-in session
is the single highest-value next step.
