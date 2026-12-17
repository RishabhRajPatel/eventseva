# Frontend QA audit — pass 1 (P0)

**Date:** 4 November 2026 · **Scope of this pass:** P0 only, website and the shared packages

## 1. Executive summary

This is **not** the full audit that was asked for. It is the first pass, taken through the P0 list
in the order advised — booking, payment, authorization, uploads — because that is where a frontend
/ backend mismatch costs someone money. The rest of the categories are listed in §9 as not done.

**One P0 defect was found, confirmed and fixed**, plus two related hardenings. The defect is worth
stating plainly: **the website's idempotency protection did not work**, and the comments in the
code asserted that it did.

Nothing here was declared on the strength of lint and unit tests. What was and was not actually
exercised is in §8 and §9.

## 2. The P0 defect

### Retrying a booking created a second booking

| | |
|---|---|
| **Severity** | **P0 — a customer could be charged twice for one booking** |
| **Where** | `apps/web/.../book/[vendorId]/[serviceId]/BookView.tsx`, `apps/web/.../cart/CartView.tsx` |
| **Status** | Fixed, with regression tests |

**Expected:** a retried request carries the key the first attempt used, the server recognises it and
returns the booking it already made.

**Actual:** every attempt minted a fresh key, so the server correctly saw two different requests and
made two bookings.

```ts
// BookView.tsx — before
headers: { 'Idempotency-Key': newKey() },   // ← a new random key on every call
```

`newKey()` is `` `${prefix}-${Date.now()}-${Math.random()}` `` — a different value each time it is
called, and it was being called *inside* the request. The server does exactly what it should:

```sql
SELECT id FROM checkouts WHERE customer_id = $1 AND idempotency_key = $2
```

A different key is a different checkout. So the header was decorative.

**How to reproduce:** book a service, with the network throttled so the request times out after the
server has already committed it. Press Book again. Two bookings, two holds on the vendor's slot,
two amounts payable.

**Why it was not caught:** `cross-platform.spec.ts` has "a retried request books once" and it
passes — because the test sends the *same* key twice, which is the contract the backend promises.
The backend was never wrong. The website just stopped holding up its end, and no frontend test
covered the header.

**What makes this a real find rather than a theoretical one:** the **customer app does it
correctly** and has all along —

```ts
// apps/customer/src/app/vendor/[id]/engine.tsx
const keyRef = useRef({ body: '', key: newKey() });
if (keyRef.current.body !== json) keyRef.current = { body: json, key: newKey() };
```

The pattern existed, was right, and was lost when the website was written.

**The fix:** that rule now lives once, in `packages/app-shared/src/idempotency.ts`, as
`idempotency()` — one key per distinct request body, a new one only when the request changes, and
`done()` after a success so the next booking is a new booking rather than a retry. Both website
call sites use it. Six tests pin the behaviour, including the two that matter: a retry reuses the
key, and a changed price does not.

## 3. Hardenings alongside it

Both are the same underlying mistake: `disabled={busy}` is driven by React state, which lands a
render later, so it is not by itself a guard against a second submit.

docs/UX.md §3 already says so — *"Double taps must never send twice; guard inside the handler too,
not only with `disabled`."* Three handlers did not.

| Handler | File | Worst case |
|---|---|---|
| `bookNow` | `BookView.tsx` | two bookings |
| `send` | `CartView.tsx` | two checkouts |
| `pay` / `payDev` | `CheckoutView.tsx` | **two payments** |

Each now takes a synchronous ref before touching state, and releases it in the same place it
releases the state.

These are hardenings rather than confirmed defects: on a fast machine React flushes a discrete
click before the next one arrives, so `disabled` usually wins. "Usually" is not the standard for a
payment button.

## 4. What was checked and is correct

| Check | Result |
|---|---|
| XSS via vendor descriptions / reviews | **No `dangerouslySetInnerHTML` or `innerHTML` anywhere** in the website or the panel |
| Tokens in browser storage | The website keeps **only the cart** in `localStorage`; the token pair is in httpOnly cookies and never reaches JS |
| 401 handling | `api.ts` refreshes once, and ends the session if the refresh is also refused |
| Price changed between quote and booking | Both call sites catch `PRICE_CHANGED`, drop the stale price and ask again rather than booking a total the customer never saw |
| Cart conflicts | `itemIndex` from the API is mapped back to the line that failed, by name |
| Backend authority | Nothing in the website decides a price, a hold or a payment state |

The admin panel's token in `sessionStorage` is the known, documented exception — see
`SECURITY_REVIEW.md` finding 1. It was not re-audited here.

## 5. Found, not fixed

| # | Issue | Severity | Why not fixed here |
|---|---|---|---|
| 1 | **The website has no offline handling at all.** No match for `navigator.onLine`, `offline` or any banner. The customer app has `OfflineBanner.tsx`; UX.md §5 requires "a slim banner: No internet. Showing saved data", retry on reconnect | **P1** | It is a feature, not a repair — needs a decision about where the banner lives and what "saved data" means on the web |
| 2 | **Untranslated error fallback.** `errorMessage()` returns the hardcoded English `'Something went wrong. Please try again.'` for anything that is not an `ApiError` — which is exactly the network failures. A Hindi visitor gets English at the worst moment | **P1** | The fix is to thread `t` through every call site; worth doing deliberately rather than in a P0 pass |
| 3 | No explicit handling for **429** anywhere in the website | **P2** | The API's own message is shown, so it is not silent — but there is no "too many requests, wait" affordance |

## 6. Affected files

```
packages/app-shared/src/idempotency.ts        new — the rule, in one place
packages/app-shared/src/idempotency.test.ts   new — 6 tests
packages/app-shared/src/booking-form.ts       re-exports it, so existing imports are unchanged
apps/web/src/app/(customer)/book/[vendorId]/[serviceId]/BookView.tsx
apps/web/src/app/(customer)/cart/CartView.tsx
apps/web/src/app/(customer)/checkout/[id]/CheckoutView.tsx
```

## 7. Fix recommendations for §5

1. **Offline:** a client component in `(customer)/layout.tsx` listening to `online`/`offline`,
   rendering the banner, and asking React Query to refetch on reconnect.
2. **Errors:** give `errorMessage` an optional translator, as the apps' `errorText(t, e)` does, and
   add the fallback string to both bundles.

## 8. Tests

| Suite | Result |
|---|---|
| `@eventseva/app-shared` | **23 pass, 0 fail** (17 before; 6 added here) |
| `@eventseva/web` | **45 pass, 0 fail** |
| Website lint + `tsc` | clean |
| Website production build | exit 0 |

## 9. Not done — the honest list

This pass covered **P0 on the website and the shared packages**. None of the following was done,
and nothing in this document should be read as covering it.

**Platforms not audited at all:** the customer Android app, the Partner Android app, the admin
panel. No emulator and no device exist on this machine, so neither app can be run; the panel was
only touched where it shares the palette.

**Categories not audited:** form validation (B in full), network and API errors beyond the codes
above, the booking lifecycle cases D1–D15 except duplicate submission, Razorpay's lifecycle,
vendor availability concurrency, rental inventory, chat and notifications, deep links, app restart,
multi-tab session changes, keyboard overlap, accessibility and keyboard navigation, localization
beyond the one finding above.

**Upload edge cases (E):** the 24 tests added earlier cover resize, HEIC, cancel, retry, HTTP and
network failure, and two concurrent uploads. **Not covered:** a 0 KB file, a corrupted image, a PDF
renamed as JPG, EXIF rotation, a signed URL expiring mid-upload, a page refresh mid-upload, and
Cloudinary's own 401/403/413/500 — the last of these needs the real service.

**No browser testing of any flow.** Playwright is not installed. Chrome headless was used for
screenshots of static pages only; no form was submitted, no booking made, no payment attempted in a
browser. The double-submit hardenings in §3 are therefore **reasoned, not observed** — the
idempotency defect in §2 is proven from the source on both sides, but the click behaviour is not.

**No payment testing.** `PAYMENT_PROVIDER=fake`, and Razorpay has still never been contacted —
see `GO_NO_GO.md` blockers 1–3.

## 10. Release blockers

Unchanged from `GO_NO_GO.md`: Razorpay unverified, MSG91 unverified, no Android build. The defect
in §2 would have been a blocker; it is fixed, but **the fix has not been exercised against a real
double submission in a browser**, which is the next thing to do.

---

# Addendum — section G (frontend security)

**Date:** 5 November 2026. Driven in a real browser; payloads were actually fired, not reasoned about.

## G.1 Results

| Case | Result | Evidence |
|---|---|---|
| **XSS via vendor descriptions and reviews** | **Inert** | No `dangerouslySetInnerHTML` or `innerHTML` anywhere in the website or the panel — the only way to get markup past React |
| **HTML/script injection in text fields** | **Inert — tested, not assumed** | Six payloads reflected through `/search?q=` : `<script>`, `"><img onerror>`, `<img onerror>`, `javascript:`, `<svg onload>`, `<iframe srcdoc>`. **None executed, none injected markup** (checked by setting a flag from the payload and querying for injected nodes) |
| **Token in localStorage** | **Clean on the website** | Only the cart is stored. The token pair is in httpOnly cookies and never reaches JS. The admin panel's `sessionStorage` token is the known, documented exception (`SECURITY_REVIEW.md` finding 1) |
| **Customer reaching admin routes** | **Closed** | The panel is a separate origin with its own login. `/`, `/vendors`, `/bookings`, `/complaints`, `/settings`, `/audit` all redirect to `/login` without a session, and **no route rendered vendor, booking or payout data** |
| **Vendor seeing another vendor's data** | **Not fully tested** | The proxy attaches the vendor's own token by path (`/papi`), and the API scopes by vendor — but two vendor sessions were never run side by side |
| **Sensitive data in browser logs** | **Clean** | **Zero `console.log`/`debug`/`info`** anywhere in `apps/web` or `apps/admin` |
| **Upload URL / signature tampering** | **Closed, and proven against the real service** | The allow-list and the folder are *inside* the signature; Cloudinary itself refused a re-aimed signature with 401 (`SMS_MEDIA_VERIFICATION.md`). The API verifies the store's signed reply before saving a row |
| **Unauthorized deep links** | **Closed** | `/partner`, `/partner/photos`, `/partner/earnings`, `/account/bookings`, `/account/bookings/<uuid>`, `/checkout/<uuid>` all show a log-in prompt with no data |
| **Double payment submission** | **Fixed this session** | `pay()` and `payDev()` now take a synchronous ref before touching state; `disabled` alone lands a render later |

## G.2 The URL sinks, which React does not protect

React escapes text but not `href`/`src`, so a `javascript:` URL in a link is a real path to execution. Checked:

- **No `href` or `src` is built from API data anywhere** in the website.
- `window.open` is used in four places, all in the admin panel for document links, and all go through
  `documentUrl()` → `sameOriginApiPath()` (anchored `^/v1/[\w/-]`, so `javascript:` and the
  protocol-relative `//host` both fail) or `isSafeExternalUrl()` (an anchored allow-list of five
  patterns: `tel:`, Google Maps, our Play Store pages, and two Cloudinary hosts). Both have tests.

## G.3 Headers

All three origins carry a CSP, `X-Frame-Options: DENY` (`SAMEORIGIN` on the API),
`X-Content-Type-Options: nosniff`, a Referrer-Policy, a Permissions-Policy and HSTS.

`'unsafe-eval'` appears in the CSP on the dev server. It is **dev-only** — verified by running a
production build on a separate port and reading the header back:

```
script-src 'self' 'unsafe-inline' https://checkout.razorpay.com
unsafe-eval present in production? 0
```

`'unsafe-inline'` does remain in production on both front ends. That is the known accepted risk for
the panel; on the website the consequence is smaller, because there is no token in JS-readable
storage for an injected script to steal.

## G.4 Not tested

- **Stored XSS.** Everything above is *reflected*. A payload saved as a vendor description or a
  review and then re-rendered was never tried, because that needs a vendor session and admin
  approval. The absence of `innerHTML` makes it unlikely, but it is unproven.
- **Vendor-to-vendor isolation** in the browser: one vendor session, not two.
- **CSRF.** Not examined at all. The cookies are `SameSite=Lax`, which was read, not tested.
- **Session fixation, token rotation on login, and multi-tab logout** were not driven.
