# Production launch checklist

Work top to bottom. `docs/DEPLOY.md` is the how; this is the what-and-in-what-order, with the things
that are easy to forget and expensive to get wrong. Anything marked **(account)** needs access to an
external service that the deploying engineer must hold.

## 1. Accounts and keys — before anything else

- [ ] **(account)** Razorpay: business verified, **live** keys issued, webhook secret generated.
- [ ] **(account)** MSG91: DLT registration done, sender id approved, OTP template approved **in
      both English and Hindi** (Hindi needs its own template id).
- [ ] **(account)** Cloudinary: account created, `CLOUDINARY_URL` copied from Settings → API Keys.
- [ ] **(account)** Firebase: service account JSON downloaded for FCM.
- [ ] **(account)** Domain registered; DNS for `eventseva.in`, `api.eventseva.in`,
      `admin.eventseva.in` pointing at the server.
- [ ] Secrets generated and stored in a password manager, **not** in git or chat:
      `JWT_SECRET`, `OTP_PEPPER` (`openssl rand -base64 48` each, different),
      `BANK_DETAILS_KEY` (`openssl rand -base64 32`), `POSTGRES_PASSWORD`.
- [ ] `BANK_DETAILS_KEY` backed up separately. **Lose it and no vendor bank account or admin 2FA
      secret can ever be read again.** It must never change after the first vendor is onboarded.

## 2. Rehearse on staging — do not skip

- [ ] Staging stack up with `NODE_ENV=development`, real Cloudinary, real MSG91, and Razorpay in
      **test mode** (`PAYMENT_PROVIDER=razorpay` with the `rzp_test_` key).
- [ ] Razorpay test-mode run-through completed as described in
      `docs/reports/PAYMENT_VERIFICATION.md` → "Recommended controlled test". This is the only thing
      that exercises the real Razorpay HTTP client, which has never run. **Treat it as a blocker.**
- [ ] One real SMS received on a real phone, in English and in Hindi.
- [ ] One photo, one video and one PDF uploaded to real Cloudinary; the PDF is **not** publicly
      reachable without a signed link.
- [ ] `pnpm smoke` passes against staging (see DEPLOY.md).
- [ ] `docs/PHONE_TEST.md` completed on a physical Android device against staging.

## 3. Production configuration

- [ ] `apps/backend/.env` filled in on the server. Every value is explained in
      `apps/backend/.env.example`; the reference table is `docs/ENVIRONMENT.md`.
- [ ] `NODE_ENV=production`. The API now refuses to start with: console OTP, the fake payment
      gateway, weak secrets, local media storage, a missing `CLOUDINARY_URL`, or an `rzp_test_`
      payment key. If it starts, those are all right.
- [ ] `TRUST_PROXY=1` (behind Caddy/Nginx), so rate limits see each user's real IP and not the
      proxy's.
- [ ] `OTP_DAILY_SMS_BUDGET` set to roughly 3× expected daily logins.
- [ ] `PLATFORM_LEGAL_NAME`, `PLATFORM_ADDRESS`, `PLATFORM_GSTIN` exactly as registered — they go on
      commission invoices to vendors.

## 4. Bring it up

- [ ] `docker compose up -d --build`; all services healthy; `curl https://api.eventseva.in/health`
      returns `{"ok":true}`.
- [ ] Migrations applied (watch `docker compose logs api`). They run automatically, each in a
      transaction, and are now guarded by an advisory lock so two containers starting together
      queue instead of colliding.
- [ ] First super admin created (`pnpm create-admin`), 2FA secret scanned into an authenticator app,
      **8 recovery codes stored in the password manager**.
- [ ] One further admin per real person, with the narrowest role that does their job
      (`support`, `verifier`, `finance`). Do not share the super admin login.

## 5. Edge and network

- [ ] HTTPS on all three names, certificates auto-renewing (Caddy does this).
- [ ] Firewall: only 80 and 443 open to the world. Ports 3000/3001/3002 and PostgreSQL 5432 must
      **not** be reachable from outside — `BIND` stays at `127.0.0.1`.
- [ ] SSH on keys only, password login disabled.
- [ ] Razorpay webhook pointed at `https://api.eventseva.in/v1/payments/webhook` with events
      `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`, using the same
      secret as `RAZORPAY_WEBHOOK_SECRET`.
- [ ] Play Console: privacy policy `https://admin.eventseva.in/privacy`, account deletion
      `https://admin.eventseva.in/account-deletion`.

## 6. Backups and monitoring

- [ ] Nightly `pg_dump` cron installed (DEPLOY.md → Backups), writing to `/backups`.
- [ ] `/backups` copied off the machine. A backup on the same disk is not a backup.
- [ ] **A restore tested** into a scratch database — see `docs/BACKUP_RECOVERY.md`. Do this before
      launch, not after the first incident.
- [ ] Uptime check on `https://api.eventseva.in/health` from outside the server.
- [ ] A named person checks Admin → Dashboard alerts and Admin → Payment events ("Problems only")
      daily for the first fortnight.
- [ ] *(Recommended, needs an account)* An error reporter wired up — see finding 2 in
      `docs/reports/SECURITY_REVIEW.md`.

## 7. Go live on payments

Do this last, deliberately, and not on a Friday.

- [ ] Switch `RAZORPAY_KEY_ID`/`SECRET` to the `rzp_live_` pair, restart the API.
- [ ] **One controlled live transaction**: a real booking with a ₹1–₹10 advance, from a real phone.
      Confirm it in the Razorpay dashboard *and* in Admin → Payment events.
- [ ] Refund that same booking. Confirm the refund reaches the card/UPI and
      `refund.processed` is logged.
- [ ] Only then announce to vendors and customers.

## 8. Rollback

If something is wrong after a deploy:

```bash
git checkout <previous-good-commit>
docker compose up -d --build
docker compose logs -f api
```

Migrations that already ran stay — they are forward-only by default. Every migration file has a
`-- migrate:down` section if one genuinely has to be reversed by hand; take a backup first and see
`docs/MIGRATIONS.md`.

To stop taking new money without taking the site down, set `PAYMENT_PROVIDER` back to the test key
and restart: bookings can still be made and managed, and nothing can be charged.
