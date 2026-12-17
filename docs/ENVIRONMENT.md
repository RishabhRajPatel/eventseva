# Environment variables

Every setting is explained where it is set, in `apps/backend/.env.example`. This page is the other
view: grouped by **what goes wrong if you get it wrong**, which is what you want when something is
already wrong.

The API validates its configuration at boot and refuses to start rather than run half-configured.
In production it additionally refuses console OTP, the fake payment gateway, weak secrets, local
media storage, a missing `CLOUDINARY_URL`, and an `rzp_test_` payment key.

## Cannot be changed later

| Variable | Why it is one-way |
|---|---|
| `BANK_DETAILS_KEY` | Encrypts vendor bank account numbers and admin 2FA secrets. Change it and every existing one becomes unreadable — permanently. 32 random bytes, base64. Back it up with the database backups. |

## Changing it logs everyone out

| Variable | Effect |
|---|---|
| `JWT_SECRET` | Every customer, vendor and admin session ends at once. Recoverable — people log in again — but do it deliberately. |
| `OTP_PEPPER` | Outstanding OTP codes stop working. Harmless at 3am, annoying at 8pm. |

## Money

| Variable | Getting it wrong means |
|---|---|
| `PAYMENT_PROVIDER` | `fake` takes no money at all. Refused in production. |
| `RAZORPAY_KEY_ID` | An `rzp_test_` key in production means no money is ever taken while every booking reads as paid. Refused at boot. An `rzp_live_` key outside production charges real cards — allowed only with `ALLOW_LIVE_PAYMENTS=yes`. |
| `RAZORPAY_WEBHOOK_SECRET` | Must match the secret in the Razorpay dashboard, or every webhook is rejected as a forgery and bookings only confirm via the slower reconciler. |
| `ADVANCE_PERCENT`, `COMMISSION_PERCENT` | Commission comes out of the advance, so commission must be ≤ advance. Checked at boot. Changing them does not reprice existing bookings — each keeps the snapshot it was made with. |
| `CASH_DUES_LIMIT_PAISE` | Above this, customers stop being offered cash for that vendor. |
| `PLATFORM_LEGAL_NAME`, `PLATFORM_ADDRESS`, `PLATFORM_GSTIN` | These appear on commission invoices to vendors. With a GSTIN set, 18% GST is added to the commission. Wrong values mean wrong tax documents. |

## Reaching real people

| Variable | Getting it wrong means |
|---|---|
| `OTP_PROVIDER` | `console` prints codes to the log — development only, refused in production. |
| `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_TEMPLATE_ID_HI` | Read at boot, so a missing key stops the server rather than the first login of the day. Without the Hindi template id, Hindi users get the English message. |
| `OTP_DAILY_SMS_BUDGET`, `OTP_BUDGET_ALERT_PERCENT` | Protects against SMS-pumping fraud. At 100% only existing users still get codes; at 150% nobody does. Set it to about 3× normal daily logins. |
| `OTP_MAX_PER_PHONE_*`, `OTP_MAX_PER_IP_*` | The phone limits are the real protection. Many Indian users share one IP (CGNAT, venue wifi) — if genuine users get blocked, raise the **IP** limits, not the phone ones. |
| `FIREBASE_SERVICE_ACCOUNT` | Unset means pushes are only written to the log. The app still works; people just stop being told things. |
| `REVIEW_PHONE`, `REVIEW_OTP` | The Google Play reviewer's fixed login. Leave empty to disable. |

## Files

| Variable | Getting it wrong means |
|---|---|
| `MEDIA_STORAGE` | `local` writes to the container's disk, which is lost on restart. Refused in production. |
| `CLOUDINARY_URL` | Required in production. Without it the server used to start and then 503 every upload — so vendors could not onboard at all. Now refused at boot. Format: `cloudinary://<api_key>:<api_secret>@<cloud_name>`. |

## Behind a proxy

| Variable | Getting it wrong means |
|---|---|
| `TRUST_PROXY` | `0` behind a reverse proxy makes every request look like it comes from the proxy, so per-IP rate limits count all users as one person and block everybody. Set it to the number of proxies in front — `1` for Caddy or Nginx. |
| `BIND` | Compose only. Leave at `127.0.0.1` in production so the app ports are not reachable from the internet; set `0.0.0.0` only for a LAN phone test. |

## Capacity

| Variable | Notes |
|---|---|
| `DB_POOL_MAX` | Connections **per API server**. The total across all servers must stay below PostgreSQL's `max_connections`. |
| `RATE_LIMIT_PER_MIN`, `AUTH_RATE_LIMIT_PER_MIN` | Per IP per minute. The auth limit should stay well below the general one — sending OTPs costs money. |
| `BOOKING_SWEEP_SEC` | How often expired requests are closed and past events completed. The payment reconciler runs at 5× this interval. `0` turns both off (tests only). |

## The front ends

Built into the bundle at build time, so changing one needs a rebuild, not a restart.

| Variable | Where |
|---|---|
| `API_URL` | Website and admin panel, at `next build`. Inside Docker this is `http://api:3000` — the browser never talks to the API directly. |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_PANEL_URL`, `NEXT_PUBLIC_SUPPORT_EMAIL` | Website and panel. |
| `NEXT_PUBLIC_PAYMENTS` | `dev` adds a "Test payment" button. Must not be `dev` in production. |
| `EXPO_PUBLIC_API_URL` | Both apps, in `eas.json`, at build time. A LAN address here ships an app that cannot reach anything. |
| `EXPO_PUBLIC_PAYMENTS` | As above, for the apps. |
| `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` | The cloud name in production; an API base URL only when the backend runs `MEDIA_STORAGE=local`. |
