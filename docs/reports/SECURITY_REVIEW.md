# Security review

**Date:** 3 November 2026 · **Scope:** API, customer website, vendor dashboard, admin panel,
deployment configuration. The two Android apps were reviewed only through the API they call.

42 security-relevant checks were run against a live stack in a real browser: 19 in the platform
security suite, 13 against the admin panel, 10 against the infrastructure. All pass. Three findings
below are *not* failures — they are weaknesses with no test that can fail on them.

## Verified

**Session isolation.** A customer token is refused by every vendor route (`PARTNER_APP_ONLY`), the
vendor proxy will not carry a customer session, and the four token-issuing routes are not reachable
through either proxy. Customer and vendor cookies are separate, so one browser can hold both without
either leaking into the other.

**Ownership.** One vendor cannot read or change another's booking, service, car or document (404 in
every case, not 403 — the resource does not exist as far as they are concerned). One customer cannot
read another's booking or cash receipts. A vendor cannot open a chat from a booking that is not
theirs.

**Admin authorisation.** Password + TOTP, with a wrong password and a wrong code producing the same
message so neither half can be probed. TOTP codes cannot be replayed. Role-based access is enforced
on the API *and* reflected in the menu: a verifier is neither shown nor served `/payouts`.

**Step-up for money and personal data.** Reading a vendor's bank account needs a fresh authenticator
code on top of a valid session. A correct code opens a five-minute window — which is bound to that
session, so a second login does not inherit it, and a token lifted from elsewhere cannot ride it.
Wrong step-up codes count towards the same lockout as wrong logins.

**Transport and browser hardening.** HSTS, CSP, `nosniff` and frame-options on every API response.
Session cookies are `httpOnly`, `SameSite=Lax`, and `Secure` whenever `NODE_ENV=production`. Personal
API answers are `no-store`; only the public catalogue is cacheable. No `Access-Control-Allow-Origin`
is sent at all — the website and panel reach the API through their own origin, and the apps are not
subject to CORS, so there is nothing to open.

**Payments.** Webhook signatures are checked against raw bytes with a timing-safe comparison;
unsigned, wrongly signed, and correctly-signed-over-different-bytes bodies are all refused. Client
claims of payment are never trusted. See `PAYMENT_VERIFICATION.md`.

**Uploads.** Every upload is signed server-side per vendor; a signature issued to one vendor does not
work for another, and a file cannot be registered without the store's own signature. Private
verification documents are not readable without an expiring signed link (403 otherwise), and the
document list returns no URLs at all.

**Rate limiting.** Enforced and returns `Retry-After`. The OTP/login routes carry a tighter limit
than the rest. OTP sending is additionally bounded per phone, per IP and by a daily SMS budget.

**Audit.** Every admin action is written to `admin_audit_log`; each HTTP request carries an
`X-Request-Id` that is echoed and stored with the state changes it caused.

## Findings

### 1. The admin token lives in `sessionStorage`, behind a CSP that allows inline script — medium

`apps/admin/src/lib/session.ts` keeps the bearer token in `sessionStorage` so that closing the tab
logs the admin out. That part works: there are no cookies, nothing in `localStorage`, and a fresh
browser starts logged out (verified).

The weakness is that any script running on the panel's origin can read it, and the panel's CSP sets
`script-src 'self' 'unsafe-inline'`. `unsafe-inline` means an injected inline `<script>` executes, so
the CSP does not in practice protect the token from an XSS in the panel.

What limits the damage today: the token lasts 8 hours and is never refreshed; the panel is on its own
origin, so an XSS on the customer site cannot reach it; `connect-src 'self'` makes exfiltration
awkward; and — the real control — **money and personal data still need a fresh TOTP code**, which a
stolen token does not provide.

*Recommendation:* replace `'unsafe-inline'` with a per-request nonce for the panel's CSP. That is a
rendering change and was not made during this review, days before launch. Moving the token to an
httpOnly cookie would be the stronger fix but is a larger change to the auth model.

### 2. No error reporting or alerting integration — medium

Errors go to stdout. There is no Sentry (or equivalent) DSN, so a production exception is visible
only to whoever reads container logs. The application does raise `system_alerts` rows for the things
that matter most to money (`payment_amount_mismatch`, `refund_failed`), and the admin dashboard
counts them — but nothing pages anyone.

*Recommendation:* add an error reporter before launch, or at minimum a daily check of Admin →
Dashboard alerts and `docker compose logs api | grep ERROR`. Requires an external account.

### 3. A transient push failure is never retried — low

`PushService.dispatchPending` marks a batch `pushed_at = now()` before delivering it. That claim is
what stops two dispatchers sending twice, but it also means an FCM 5xx or a network timeout
(`PushResult = 'error'`) is never tried again: the push is lost.

The information is not lost — the notification row still appears in the in-app feed on all four
front ends — so this degrades a convenience rather than losing data. Hard failures are handled
correctly: an invalid token is deleted.

*Recommendation:* on `'error'` (and only `'error'`), return the row to the queue with an attempt
counter, so it is retried a bounded number of times. This was **not** changed here because
`deliver()` sends to every device for a user, so a naive retry would re-send to devices that already
received it; the fix needs per-device tracking and deserves its own change with tests.

## Not covered by this review

- The two Android apps as built artefacts: no APK was produced, installed or inspected.
- The production server itself: DNS, TLS certificates, firewall rules, SSH access and OS patching
  exist only on the real host.
- Any penetration testing beyond the checks listed above.
- MSG91/OTP delivery (deferred at the owner's request).
