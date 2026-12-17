# Go / no-go launch assessment

**Date:** 3 November 2026 · **Assessed by:** production readiness review

## Verdict

**NO-GO for taking real payments today. GO for everything up to that line.**

The platform itself is in good shape: the booking engine, the two websites and the admin panel are
tested to a degree that would embarrass most launches, and the configuration now refuses to start in
the ways that used to fail quietly. What is missing is not quality — it is *contact with the real
outside services*. Of the three integrations, **Cloudinary is now verified against the real service**; Razorpay and
MSG91 have still never exchanged a packet with their providers.

That is a few hours of work, not weeks, and until it is done nobody can honestly say the money path
works.

## What is proven

| Area | Evidence |
|---|---|
| Booking engine, customer site, vendor dashboard | 113 browser/API checks, all passing |
| Admin panel: auth, 2FA, step-up, RBAC, reconciliation, refunds, disputes, audit | 13 browser checks, all passing |
| Platform security: session isolation, ownership, cookies, webhooks, uploads | 19 checks, all passing |
| Infrastructure: health, rate limits, CORS, headers, backup/restore, migration races, workers | 10 checks, all passing |
| Package and backend suites | 733 tests, all passing |

See `docs/reports/PAYMENT_VERIFICATION.md`, `SECURITY_REVIEW.md` and `SMS_MEDIA_VERIFICATION.md`.

## Blockers

Each must be closed before real money moves. None requires new code.

| # | Blocker | Why it blocks | Who can close it |
|---|---|---|---|
| 1 | `RazorpayGateway` has never run against Razorpay | The class that speaks HTTP to `api.razorpay.com` is unexecuted. Its request/response shapes are written from the docs. If a field name is wrong, payments fail on the first real customer | Razorpay account holder, in **test mode** — no money moves |
| 2 | No webhook has ever been delivered by Razorpay | Signature verification is proven only against bytes we signed ourselves | Same, same session |
| 3 | No controlled live transaction | Test mode does not prove live keys, live settlement, or the bank leg | Owner, with explicit approval, ₹1–₹10 |
| ~~4~~ | ~~Cloudinary never contacted~~ **CLOSED 3 Nov** | Verified live against cloud `keidpig5`: Cloudinary accepts the signed upload, serves photos publicly, keeps documents private (public host 404s), honours the expiring admin link (tampered → 401) and refuses a signature pointed at another vendor's folder (401). 5/5 live, 10/10 contract | Done. Video upload and a secret rotation remain |
| 5 | MSG91 unverified | Deferred during this review. No real SMS has been sent | Owner, when ready |
| 6 | Neither Android app has been built or installed | No APK exists. The apps' own test suites pass (290 tests), but no device has run one | Needs EAS and a physical Android phone |

Blockers 1 and 2 are rehearsals that cost nothing. Blocker 3 is the only one that spends money, and
it needs your explicit say-so — it has not been done.

## Risks accepted, not blocking

| Risk | Severity | Position |
|---|---|---|
| Admin token in `sessionStorage` behind a CSP allowing inline script | Medium | Real compensating controls: step-up 2FA on all money and personal data, 8-hour token, separate origin. Fix (nonce-based CSP) is a rendering change — do it after launch, not days before. See `SECURITY_REVIEW.md` finding 1 |
| No error reporting integration | Medium | Mitigate with a named person checking Admin → Dashboard alerts and Payment events daily for the first fortnight. Wire up a reporter when an account exists |
| Transient push failures are not retried | Low | The in-app notification feed still has every message on all four front ends. The fix needs per-device tracking and its own tests |
| Up to 24 hours of data loss on a nightly backup | Low now, Medium later | Acceptable at launch volume. Move to point-in-time recovery once real money is flowing |

## Fixed during this review

- Production now refuses an `rzp_test_` payment key — which would have taken no money while every
  booking read as paid.
- A live key outside production now needs `ALLOW_LIVE_PAYMENTS=yes`, so a smoke test cannot quietly
  charge real cards.
- Production now refuses a missing `CLOUDINARY_URL`, instead of starting and then failing every
  upload — which would have blocked vendor onboarding entirely, discovered by the first vendor.
- Migrations take an advisory lock, so two API containers starting together queue instead of one
  crashing on boot. Demonstrated with two concurrent migrators against a scratch database.

## The path to go

1. Razorpay **test mode** rehearsal on staging — closes blockers 1 and 2.
   (`PAYMENT_VERIFICATION.md` → "Recommended controlled test")
2. ~~Cloudinary~~ — **done 3 November**. One video upload on staging still worth doing; it is now a
   single scripted run (`apps/backend/scripts/verify-cloudinary-video.ts`, needs a short `.mp4` and
   the account's `CLOUDINARY_URL`). Rotate the API secret first — see `SMS_MEDIA_VERIFICATION.md`.
3. MSG91 on staging: one real SMS, both languages — closes blocker 5.
4. Build both Android apps, install on a phone, work through `ANDROID_RELEASE.md` — closes
   blocker 6.
5. Deploy to production following `LAUNCH_CHECKLIST.md`.
6. Switch to live keys and make **one** controlled low-value transaction, then refund it — closes
   blocker 3.
7. Announce.

Steps 1–4 can run in parallel and are a day's work between them. Step 6 is the only one that needs
a decision rather than effort.

## What would change this verdict to GO

All remaining blockers closed, with the result of each written down — build ids for the apps, a Razorpay
dashboard screenshot for the live transaction and its refund, and the date of the first tested
restore. Then this document gets a second entry saying so.
