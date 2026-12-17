# Payment verification report

**Date:** 3 November 2026 · **Provider:** Razorpay · **Mode exercised:** `PAYMENT_PROVIDER=fake` only

This records what has and has not been proven about the money path. Read the last section first: the
headline is that the booking logic around payments is well covered, and the Razorpay HTTP client
itself has never run against Razorpay.

## What was verified

Each line below is covered by an automated test in `apps/backend/test/` that runs in CI, or by a
browser check in the QA harness. All of it runs against `FakeGateway`, which implements the same
`PaymentGateway` interface and the same HMAC signature scheme.

| Requirement | How it is met | Evidence |
|---|---|---|
| Order creation | `POST /v1/bookings/:id/pay` (`?part=advance\|balance\|deposit`) creates the order server-side | `bookings.spec.ts` |
| Amount computed on the server | The client sends no amount. It sends `expectedTotalPaise`, and a mismatch is refused with `PRICE_CHANGED` rather than repriced | `edge-cases.spec.ts`, QA `p2-crossplatform` |
| Payment signature validation | HMAC-SHA256 over `orderId\|paymentId`, compared with `timingSafeEqual` after a length check | `gateway.ts`, `bookings.spec.ts` |
| Webhook signature validation | HMAC-SHA256 over the **raw bytes** (`rawBody: true` in `main.ts`), timing-safe | `booking-lifecycle.spec.ts`, QA `p3-security` (unsigned → 401, wrong signature → 401, signature over different bytes → 401) |
| Webhook deduplication | `webhook_events` is keyed on `(provider, event_id)`; a repeat returns `{ok, duplicate: true}` and runs nothing. When Razorpay sends no event id, a SHA-256 of the body is used instead | `booking-lifecycle.spec.ts`, QA `p5-admin` (no duplicate ids in the table) |
| Successful payment | `payment.captured` confirms the booking exactly once; payments are locked and checked by status | `booking-lifecycle.spec.ts`, `concurrency.spec.ts` |
| Failed payment | `payment.failed` notifies the customer, leaves the order open, and the same order can still be paid | `checkout-pay.spec.ts` |
| Delayed / lost webhook | A reconciler asks Razorpay about unconfirmed orders every 10 minutes for 3 days (`capturedPayment`) | `checkout-pay.spec.ts` |
| Duplicate payment events | Second delivery of the same event id is a no-op | `booking-lifecycle.spec.ts` |
| Wrong amount | A captured amount that differs from the order confirms **nothing** and raises a `payment_amount_mismatch` system alert | `booking-lifecycle.spec.ts` |
| Not captured | An event whose status is not `captured` is recorded and ignored | `booking-lifecycle.spec.ts` |
| Refund initiation | Idempotent: `notes.refund_ref` carries our row id, and `findRefund` recovers a refund whose reply was lost | `edge-cases.spec.ts` |
| Refund retries | A provider outage does not block the cancellation; it retries, and gives up after 8 attempts with a `refund_failed` system alert | `edge-cases.spec.ts` |
| Refund completion | `refund.processed` and `refund.failed` are both handled; an unknown refund id is recorded and ignored | `invoices-reports.spec.ts` |
| Vendor allocation | A multi-vendor cart pays each accepted booking in one order; a vendor who declines is never charged for, and an expired share is refunded alone | `checkout-pay.spec.ts` |
| Settlement records | Payouts are rows with a status (`scheduled`/`processing`/`paid`/`held`/`failed`) and a release date; commission is taken from the advance | `invoices-reports.spec.ts`, QA `p5-admin` (`/payouts` loads for finance) |
| Stored payload hygiene | Only ids, amounts and statuses are kept from a webhook. Razorpay's entity also carries the payer's email, phone and card details; `slim()` drops them | `booking-lifecycle.spec.ts` (`evt_pii`) |
| No client-trusted success | Confirmation comes only from a verified signature, a verified webhook, or the reconciler asking Razorpay. The app saying "I paid" does nothing | by design; see `PaymentEventsService` |

## What was *not* verified

1. **No live transaction.** No real money has moved. No `rzp_live_` key has been used.
2. **No Razorpay test-mode transaction either.** `PAYMENT_PROVIDER=fake` bypasses Razorpay's API
   completely. This means `RazorpayGateway` — the class that actually speaks HTTP to
   `api.razorpay.com` — has never executed. Its request and response shapes (`order.id`,
   `items[].status`, `items[].notes.refund_ref`, the refund path) are written from the API docs and
   are unconfirmed against the live service.
3. **The webhook has never been delivered by Razorpay.** Signature verification is proven against
   bytes we signed ourselves, not against a real delivery.
4. **Settlement to a vendor bank account has never been executed** end to end with a bank.

Item 2 is the largest single risk in the launch and it is cheap to close.

## Recommended controlled test, before live

Razorpay's **test mode** exercises the real API, the real signatures and the real webhook delivery
without any money moving. This is the rehearsal that closes items 2 and 3.

On a staging stack (not production):

1. Set `PAYMENT_PROVIDER=razorpay` with the **`rzp_test_`** key id, its secret, and a webhook secret.
   `NODE_ENV` stays non-production; the config guard allows a test key there with no extra flag.
2. Point a Razorpay webhook at the staging URL (`/v1/payments/webhook`) with events
   `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`.
3. Run through, using Razorpay's test cards:
   - a successful advance payment → booking confirmed, `webhook_events` has one row;
   - the same webhook replayed from the Razorpay dashboard → `duplicate: true`, nothing changes;
   - a failed card → customer notified, order still payable;
   - a cancellation → refund created, `refund.processed` received, payout adjusted;
   - a payment left unconfirmed (close the checkout after paying) → the reconciler finds it within
     10 minutes.
4. Check Admin → Payment events shows each one once, and "Problems only" is empty.

**Then**, for live: switch to the `rzp_live_` key with `NODE_ENV=production`, and make one
real low-value booking (₹1–₹10 advance) end to end, refund it, and confirm both appear in the
Razorpay dashboard and in Admin → Payment events. That charge needs your explicit approval; it has
not been made.

## Guards added during this review

`apps/backend/src/config.ts` now refuses to start when:

- `NODE_ENV=production` and the key id starts with `rzp_test_` — production would take no money
  while every booking read as paid;
- the key id is neither `rzp_live_` nor `rzp_test_` (a typo, not a mode);
- a `rzp_live_` key is used outside production without `ALLOW_LIVE_PAYMENTS=yes`, so a smoke test
  cannot quietly charge real cards.

Covered by `apps/backend/test/production-config.spec.ts` (10 tests).
