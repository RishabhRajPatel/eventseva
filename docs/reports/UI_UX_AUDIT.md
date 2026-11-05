# UI / UX audit — pass 1

**Date:** 4 November 2026 · **Audited:** the customer website, in a real browser · **Not audited:**
see §6, which is most of what was asked for

## 1. What this pass actually did

The brief said: *"Do not claim a screen passed without visually inspecting it."* So the first thing
built was the ability to inspect — a Chrome DevTools Protocol driver
(`scratchpad/cdp.mjs`, no dependencies, Node 22's global `WebSocket`) that emulates a **real device
viewport** rather than cropping a desktop one, evaluates JavaScript in the page, and screenshots.

That matters: earlier passes reported narrow screens as "clipped" from `--window-size` screenshots.
With `Emulation.setDeviceMetricsOverride` that clipping disappears, confirming it was the capture
method and never the site. Everything below is measured in the page or seen in a screenshot.

**Checked:** 9 pages × 8 widths (320, 360, 390, 430, 768, 1024, 1280, 1440) = **72 combinations**,
plus tap-target and accessible-name measurement on 7 pages, plus 8 screenshots in
`docs/reports/ui-audit/`.

## 2. Fixed

### 2.1 Horizontal overflow at 320px — P2

| | |
|---|---|
| **Where** | Home and Packages, 320px only |
| **Expected** | No horizontal page scroll at any supported width |
| **Actual** | `scrollWidth` 336 against a 320 viewport — the page scrolled sideways by 16px |

Measured, then traced to the element rather than guessed:

```
<article class="card stack"> right=336 w=320   "Complete wedding…"
```

`.grid-wide` declared `repeat(auto-fill, minmax(20rem, 1fr))`. 20rem is 320px — wider than the
288px the column actually had once the page padding was taken off, so the track pushed the page
out. `.grid` (16rem) and `.tiles` (4.5rem) had the same latent fault at narrower containers.

**Fix:** `minmax(min(20rem, 100%), 1fr)` on all three, so a track gives way instead of overflowing.
**Re-verified: 72/72 combinations, zero overflow.** `globals.css`

### 2.2 Header navigation under the minimum tap target — P2

| | |
|---|---|
| **Where** | `.site-nav a`, `.wordmark` — every page |
| **Expected** | 48dp (docs/UX.md §3); WCAG 2.5.5 asks 44×44 |
| **Actual** | **45 × 40px** on a 390px phone — the site's primary navigation |

`min-height: 2.5rem` is 40px. Raised to 2.75rem (44px) for the nav links, and the wordmark — which
is also a link, at 103×33 — given the same. Re-measured: the header no longer appears in the
under-44 list on any page. `globals.css`

### 2.3 The home page had no `<h1>` — P1

A regression from the previous turn: replacing the hero with the search card removed the only
heading, so the site's most important page had **zero** `h1`. Caught by measuring, not by looking —
nothing about the screenshot says "no heading here".

**Fix:** the card's lead line is now the `h1`, carrying the real page title
(`web.hero.title`), styled at the label size. A visible, genuine heading rather than a hidden
stand-in. `SearchHero.tsx`, `globals.css`

## 3. Found, not fixed

| # | Issue | Severity | Note |
|---|---|---|---|
| 1 | At ≤360px the header nav scrolls horizontally with `scrollbar-width: none`, so "Log in" is **visibly cut with no indication it scrolls** (see `packages-320.png`) | P2 | Needs a design decision: a fade edge, a menu, or fewer items on a phone |
| 2 | No offline UI anywhere on the website (UX.md §5 requires a banner; the app has `OfflineBanner.tsx`) | P1 | Carried from `FRONTEND_QA_AUDIT.md` §5 |
| 3 | `errorMessage()` falls back to hardcoded English for network failures | P1 | Carried from the same place |

## 4. Verified good

Measured on 7 pages at 390px, not assumed:

| Check | Result |
|---|---|
| Exactly one `<h1>` per page | ✅ all 7 (after 2.3) |
| `<html lang>` set | ✅ |
| Links and buttons with no accessible name | **0** |
| `<img>` without `alt` | **0** |
| Horizontal overflow, 72 page×width combinations | **0** (after 2.1) |

Seen in screenshots: the search card stacks to one column below 60rem; the category strip scrolls
inside itself rather than widening the page; the SEARCH button overlaps the card edge without
colliding with the section below; the 320px packages card sits with even margins.

## 5. Screenshots

`docs/reports/ui-audit/` — `home-320`, `home-390`, `home-768`, `search-390`, `packages-320`,
`cart-390`, `partner-login-390`, `admin-login-390`. All captured at true device viewports.

## 6. Not audited — most of the brief

**Two of the five platforms were not opened at all.** The customer Android app and the Partner
Android app cannot be run here: no emulator, no device, no `adb`, and neither app includes
`react-native-web`. Nothing in this document applies to them.

**The Admin Panel and the Vendor Dashboard were seen only at their login screens.** Both need a
session. The admin needs an email, password and TOTP secret that this machine does not have; the
dashboard needs a vendor OTP login that was not driven. So of §E's screen list, these were **not**
inspected:

> vendor profile and gallery · dynamic booking forms · multi-vendor cart with items · checkout and
> payment · booking details and cancellation · vendor service builder · availability calendar ·
> earnings · rental inventory · admin dashboard and tables · upload queue

**Interaction states were not exercised.** Hover, focus, active, disabled, loading and error states
were not driven on any control. No dropdown was opened, no modal, no date picker, no toast. Tap
targets and accessible names were measured; behaviour was not.

**Not covered at all:** keyboard navigation, keyboard-covering-input on a phone, safe areas,
Hindi/English layout differences, image aspect ratios, loading skeletons, confirmation dialogs,
back navigation, pagination.

The CDP driver can do all of this — it can click, type and read computed styles. It was built in
this pass and used for measurement only. That is where the next pass should start, beginning with
a real login so the screens in §E become reachable.

## 7. Files changed

```
apps/web/src/app/globals.css          grid minimums, tap targets, .sx-lead
apps/web/src/components/SearchHero.tsx  the h1
```

Both verified: lint clean, `@eventseva/web` 45 tests pass, 72/72 widths clean, screenshots above.
