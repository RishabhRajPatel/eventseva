# UI state coverage — website

What every screen of `apps/web` shows while it waits, when it has nothing, and when it fails.

Written against a running stack: API on `:3000`, website on `:3002`, Postgres in Docker. The
dashboard rows were read with a real approved vendor signed in (Ganga Caterers, a caterer with no
services, no photos, no reviews and no payouts — so each list behind the login was genuinely
empty, not mocked). The customer rows were read as a brand-new account created through the real
OTP form, for the same reason.

Nothing here is marked verified because the component is imported. Each row below was read out of
the live DOM.

## The four states

| State | Component | Where it comes from |
| --- | --- | --- |
| Loading | `Skeleton`, `CardSkeleton`, `RowsSkeleton`, `GridSkeleton`, `FormSkeleton` | `components/States.tsx` |
| Empty | `EmptyState` (icon, title, body, action) | same |
| Error | `ErrorState`, or an inline `notice-error` with `role="alert"` | same |
| Offline | `OfflineState`, plus the site-wide `OfflineBanner` | same + `components/OfflineBanner.tsx` |

`FormSkeleton` is new in this pass: label-and-field pairs for the screens that load a form's
existing values. They used to show a bare "Loading…", which on a slow connection is an empty page
with a word on it.

## Customer screens

| Screen | Loading | Empty | Error | Verified |
| --- | --- | --- | --- | --- |
| `/` HomeView | server-rendered | n/a — rail renders only real vendors | n/a | 1366/1920 DOM |
| `/search` SearchView | skeleton | `EmptyState` | inline | DOM |
| `/services` ServicesView | skeleton | `EmptyState` | inline | DOM |
| `/services/[slug]` CategoryView | skeleton | `EmptyState` | inline | DOM |
| `/services/[slug]/search` CategoryResultsView | skeleton | `EmptyState` | inline | DOM |
| `/packages` PackagesView | server-rendered | `EmptyState` 🎁 + "Browse" | inline | DOM |
| `/vendors/[id]` VendorView | skeleton | sections hide when absent | inline | DOM |
| `/cart` CartView | `Skeleton` on the total | `EmptyState` 🛒 + "Find vendors" | inline | **live, both languages** |
| `/account/bookings` BookingsView | skeleton | `EmptyState` 📅 + "Find vendors" | inline | **live, both languages** |
| `/account/bookings/[id]` BookingDetail | skeleton | n/a — a detail page | inline | DOM |
| `/account/messages` (Chat) | `RowsSkeleton` | `EmptyState` 💬 | inline | **live, both languages** |
| `/account/profile` ProfileView | `FormSkeleton` | n/a — a form | inline | DOM |
| `/book/…` BookView | `RowsSkeleton` | n/a — a form | inline | DOM |
| `/book/…/slot` SlotBookView | — see note | n/a — a form | inline | DOM |
| `/checkout/[id]` CheckoutView | `RowsSkeleton` | n/a — a form | inline | DOM |
| `/rent/[vendorId]` RentView | skeleton; price has its own | "nothing picked" is now distinct from "price loading" | inline | DOM |
| `/help` HelpView | static | n/a | inline | DOM |
| `/login` LoginView | button spinner | n/a | inline | **live — logged in through it** |

## Vendor dashboard

All fourteen were opened in sequence as the signed-in vendor. "live" means the state below was
read off the screen, not inferred.

| Screen | Loading | Empty | Error | Live reading |
| --- | --- | --- | --- | --- |
| `/partner` DashboardView | `GridSkeleton` (16 elements) | `EmptyState` 📅 "No confirmed bookings coming up yet." | inline | ✅ both |
| `/partner/services` ServicesView | `RowsSkeleton` | `EmptyState` 🛠️ "No services yet. Add one so customers can book." + action | inline | ✅ both |
| `/partner/bookings` BookingsView | skeleton (12) | `EmptyState` 📥 "No new requests" (icon follows the tab) | inline | ✅ both |
| `/partner/bookings/[id]` PartnerBookingDetail | skeleton | optional sections hide when there is nothing to decide | inline | ✅ loading |
| `/partner/calendar` CalendarView | `RowsSkeleton` | n/a — a calendar | inline | ✅ |
| `/partner/inventory` InventoryView | skeleton (12) | `EmptyState` 📦 "No rental items yet" / 🔍 for a fruitless search | inline | ✅ both |
| `/partner/inventory/[id]` ItemEditor | `FormSkeleton` | n/a — a form | inline | ✅ |
| `/partner/inventory/settings` RentalSettingsView | `FormSkeleton` | n/a — a form | inline | ✅ |
| `/partner/photos` PhotosView | `GridSkeleton` (24) | `EmptyState` 🖼️ "Add photos — your first photo becomes the cover" | inline | ✅ both |
| `/partner/resources` ResourcesView | skeleton (9) | `EmptyState` 📦 per kind | inline | ✅ both |
| `/partner/reviews` ReviewsView | skeleton (9) | `EmptyState` ⭐ "No reviews yet" | inline | ✅ both |
| `/partner/earnings` EarningsView | skeleton (12) | `EmptyState` 💸 "No payouts for this month." | inline | ✅ both |
| `/partner/bank` BankView | `FormSkeleton` (9) | n/a — a form | inline | ✅ |
| `/partner/business` BusinessView | `FormSkeleton` (11) | n/a — a form | inline | ✅ |
| `/partner/documents` DocumentsView | `FormSkeleton` (7) | n/a — a form | inline | ✅ |
| `/partner/messages` (Chat) | `RowsSkeleton` (9) | `EmptyState` 💬 "No chats yet" | inline | ✅ both |
| `/partner/notifications` | skeleton (12) | `EmptyState` 🔔 "No notifications" | inline | ✅ both |
| `/partner/services/[id]` ServiceEditor | `FormSkeleton` | n/a — a form | inline | ✅ |
| `/partner/services/[id]/history` HistoryView | skeleton | `EmptyState` 🕓 | inline | ✅ |
| `/partner/services/package/[id]` PackageEditor | `FormSkeleton` | n/a — a form | inline | ✅ |
| `/partner/services/slot/[id]` SlotServiceEditor | `FormSkeleton` | n/a — a form | inline | ✅ |
| `PartnerShell` (the chrome) | `RowsSkeleton` | n/a | status banners for rejected / on-hold | ✅ |
| `/partner/login` PartnerLoginView | button spinner | n/a | inline | ✅ — logged in through it |

## What this pass found and fixed

**Every API error on the vendor dashboard rendered as a raw code.** Found by hitting the OTP
resend limit on the real login form: the screen showed the literal text `errors.OTP_TOO_SOON`.
The two bundles key their errors differently — the Partner app names them by its own wording
(`errors.otpTooSoon`) and maps the API's codes onto those names in its own lib, while the shared
`errorText()` that every dashboard screen calls asks for the code itself (`errors.OTP_TOO_SOON`),
the way the customer bundle is keyed. The dashboard was asking its bundle for 97 names it did not
have. `src/i18n/merge-errors.ts` now lays the codes underneath the partner's own strings, so
partner wording still wins and every other code resolves to a sentence.
`i18n-keys.test.ts` calls that same merge, so removing it fails the suite.

**Tap targets under 44px.** Filter chips and the sort rail's arrows were 40px, and the footer's
thirteen stacked links 28px. Chips and arrows are now 44px everywhere; footer links get 44px on a
touch pointer or a stacked layout.

**Skeletons where there was a word.** Sixteen screens showed "Loading…" as text. They now show
the shape of what is coming.

**Empty states.** Nine screens had a bare `<p class="muted">` where a list would be. They now
carry an icon, a sentence that says why it is empty, and an action where one exists.

## Verification

| Check | Result |
| --- | --- |
| `pnpm -r lint` (tsc + eslint, every workspace) | clean |
| Website tests | 68 pass, 0 fail |
| app-shared | 37 pass |
| Admin | 77 pass |
| Customer app | 144 pass |
| Partner app | 146 pass |
| Backend | 330 pass, 2 skipped, 0 fail |
| `next build` — website | compiled, 31/31 static pages |
| `next build` — admin | compiled |
| Horizontal overflow, 85 screen×width combinations at 360/768/1024/1366/1920 | 0 |
| Raw translation keys in the DOM, same 85 | 0 |
| Tap targets under 44px at 360 and 768 | 0 |
| Hero width at 1920 | 1200px — unchanged |
| Section width at 1920 | 1376px — the 1456px container less its gutters |
| Rail | 2 rails, 3 real vendor cards, no placeholder cards, no overflow |
| Footer `href`s matching `invalid`/`example`/`undefined` | 0 |
| Sticky header after scrolling 1106px | `top: 0` |
| Offline banner with the network cut | appears |
| Empty states in Hindi and English | read in both; language toggle re-renders them |

## Known and deliberate

- **Footer links are 28px tall on a desktop pointer.** WCAG 2.5.8 (AA) asks 24px; 2.5.5 (AAA) and
  docs/UX.md §3 ask more. A 44px floor on twelve stacked links makes the desktop footer very tall
  for a 5px miss that costs a mouse nothing, so the larger target is given to touch and to the
  stacked layout only. If the 48dp rule is meant to hold for the browser too, this is the line to
  change — `globals.css`, the `@media (pointer: coarse), (max-width: 48rem)` block.
- **`SlotBookView` has no loading indicator for availability.** It fetches busy slots in an effect
  and the calendar renders before they arrive, so for a moment a taken slot looks free. Booking
  one is still safe — the API returns `SLOT_TAKEN` — but the wasted attempt is avoidable. Fixing
  it properly means disabling the grid until availability lands, which is a change to how the
  screen works rather than a state to add, so it is noted rather than done.
- **`PartnerShell` has no error state of its own.** It has banners for a rejected or on-hold
  vendor; if the session call itself fails, what shows is the sign-in link. That is the right
  outcome, but it arrives by accident rather than by an error path.
- **The rail renders three cards** because three vendors are approved in this database. The layout
  holds five. No placeholder cards are rendered, per the decision on this.
- **No social links are rendered** because no real account URLs are configured. `SiteFooter`
  refuses anything that is not http(s) on a resolvable host, so a half-filled `.env` cannot ship
  `example.invalid` as a link.

## Not covered here

The two Expo apps. They have their own state components and their own suites (144 and 146 tests,
both passing); this pass was the website and the dashboard it serves.
