This is the EventSeva website: Next.js 16 (App Router) over the same API the two Expo apps use.
**No business rules live here.** Prices, availability, holds, refunds and payments are the server's;
this app asks and shows.

It is two products in one deployment, as two route groups:

| | Who | Where | Session | API through |
|---|---|---|---|---|
| `src/app/(customer)/` | Customers | `/`, `/search`, `/book/…`, `/account/…` | `es_at` / `es_rt` / `es_user` | `/api/*` |
| `src/app/partner/` | Vendors | `/partner/…` | `es_at_p` / `es_rt_p` / `es_vendor` | `/papi/*` |

The sessions are deliberately separate: the API scopes a token to the app it was issued for
(`PartnerAppGuard`), and one person may be both — the same person who books a photographer may rent
out chairs. Logging in to the dashboard must never log them out of their own bookings.

Each group has its own layout, header and i18next instance (`src/i18n/index.ts` for customers,
`src/i18n/partner.ts` for vendors). The root layout holds only the document, the fonts and the
language. Do not import a customer component into `/partner` or the reverse: the two bundles use
different words for the same things, and mixing them makes one read as if written for the other.

## Commands

```bash
pnpm dev     # http://localhost:3002
pnpm lint    # next typegen && tsc --noEmit && eslint — run before calling anything done
pnpm test    # node --test over src/**/*.test.ts (pure logic only; the flows are covered by
             # apps/backend/test/cross-platform.spec.ts against a real database)
pnpm build   # next build
```

`API_URL` is read when the server starts, `NEXT_PUBLIC_*` when the bundle is built.

## Tokens

The apps keep their tokens in SecureStore. A browser has no equivalent — anything JavaScript can
read, an injected script can read too — so **a token pair never reaches the browser**:

- `/auth/login` and `/auth/partner-login` (route handlers over `src/lib/server/login.ts`) verify the
  OTP and put the pair in **httpOnly** cookies, under that audience's names.
- `/api/*` and `/papi/*` are the only way the browser talks to the API. Both are `createProxy`
  (`src/lib/server/proxy.ts`) with a different audience: it adds the access token from that
  audience's cookie, and on a 401 refreshes once and sends the request again. The path decides
  which token is used, not the request — a page cannot ask for the other one's.
- `src/lib/server/proxy-rules.ts` refuses the routes that would hand a token back
  (`otp/verify`, `refresh`, `logout`). Adding a route that returns a token means adding it there.
- The browser gets one readable cookie per side — `es_user` and `es_vendor`: the name, language and
  (for a vendor) the business's state that the header draws. Neither is a credential.
  `useUser()` / `useVendorUser()` / `useLoggedIn()` / `useVendorLoggedIn()` (`src/lib/use-user.ts`)
  are how pages read them.
- `/auth/logout?as=partner` ends only the vendor session; without it, only the customer's.

Refresh tokens rotate and a reused one closes every session, so `refreshTokens` keeps one call in
flight per token — two tabs expiring together must not rotate twice.

## Shared with the apps

Import from `@eventseva/app-shared` rather than writing it again:

| What | Where |
|---|---|
| Building a booking request from a form, which questions show, which start times work | `booking-form.ts` (`toRequest`, `visibleQuestions`, `answerErrors`, `startProblem`) |
| The cart, and which package still applies to it | `cart-store.ts` (`createCart`) |
| Rental quantities and dates | `rental-form.ts` |
| **What a vendor configures on a service** — plans, price rules, availability, their own questions | `service-config-form.ts` (`toPlans`, `toPriceRules`, `toAvailability`, `toQuestions`) |
| Prices as a vendor types them | `vendor-money.ts` (`checkPrice`, `paiseToRupeesInput`) |
| The vendor's month grid and what each slot can do | `vendor-calendar.ts` |
| Grouping a vendor's bookings and their deadlines | `vendor-bookings.ts` (`groupBookings`, `remaining`) |
| English and Hindi text | `src/i18n/*.json` (customers) and `partner-*.json` (vendors) — `web.*` in each is the website's own; everything else is shared with the matching app |
| Money, dates, phone numbers, image URLs | `format.ts`, `phone.ts`, `cloudinary.ts` |

A vendor's service decides what the form asks. Never branch on a category slug: an admin adds
categories without a code change. `AnswerField` draws whatever questions the service publishes, and
the service builder draws itself from `GET /v1/partner/service-setup`.

## Prices

Only the server prices anything. The form asks `POST /v1/quotes` and sends the total back as
`expectedTotalPaise`; a different total answers `PRICE_CHANGED` and the customer is shown the new
one rather than being charged it. The same goes for the cart (`/v1/checkouts/quote`), cancelling
(`/v1/bookings/:id/cancel-preview`) and the money summary (`/v1/bookings/:id/money`).

A price is tied to the choices it was asked for: `priced.key === requestKey` in `BookView` /
`RentView`. Changing anything makes the old total stale at once.

## Payments

`src/lib/razorpay.ts` loads Razorpay's checkout.js. The order is made by the server, its amount
comes from the order, and what checkout.js returns is only ever evidence for
`/pay/verify` — a "success" in the browser is not a confirmed booking until the server says so.
`NEXT_PUBLIC_PAYMENTS=dev` adds a test button that calls `/pay/dev`; the API refuses it unless it is
running the fake gateway.

## React

The ESLint config includes the React Compiler rules, and they are errors, not warnings:

- no `setState` synchronously inside an effect — derive it during render, or put it after an `await`;
- no components defined during render (`FieldError` in `AnswerField` is a module-level function);
- no JSX built inside a `try` — `notFound()` works by throwing.

Values that differ between the server and the browser (the login cookies, the cart) go through
`useSyncExternalStore` with a server snapshot, not an effect.

A form seeded from the server uses `useSeededForm` (`src/lib/use-seeded-form.ts`), which adjusts
state during render when the thing it was derived from changes — React's own answer, and the reason
none of the editors need an effect to fill themselves in.

## Pages

Public pages (home, search, vendor, packages) are server-rendered from `src/lib/server/catalogue.ts`
so they are in the HTML for search engines; anything belonging to one customer is fetched in the
browser through `/api`. Every page must work at 360 px and read sensibly on a desktop — the shared
classes in `globals.css` (`.page`, `.with-aside`, `.grid`, `.chips`) already do this.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
