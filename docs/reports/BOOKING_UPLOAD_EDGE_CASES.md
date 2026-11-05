# Booking and upload edge cases — coverage

**Date:** 4 November 2026

The two lists, each case traced to where it is actually enforced and where it is actually tested.
The division the brief sets out is the one the code follows: **the backend decides availability,
pricing, inventory and payment state; the frontend shows the answer and handles the interaction.**
So each case is split that way, and the frontend half is what this pass worked on.

## D. Booking edge cases

Every one of the fifteen has backend specs touching it. The backend suite is 330 tests and passes
(`TEST_RUNS.md` §8). The column that matters here is the last one.

| # | Case | Backend enforcement | Frontend handling |
|---|---|---|---|
| 1 | Double-click submit | `Idempotency-Key` → same checkout returned | **Fixed this session.** The key was minted per attempt, so it protected nothing; now one key per request body, held across retries. Plus a synchronous in-handler guard on Book, Cart and **Pay**. `FRONTEND_QA_AUDIT.md` §2 |
| 2 | Two customers, same slot | `concurrency.spec.ts`, `cross-platform.spec.ts` — one booking survives | `SLOT_TAKEN` has a sentence in both languages ✓ |
| 3 | Availability changes mid-booking | `DATE_BLOCKED`, `CLOSED_THAT_DAY`, `DAY_FULL`, `DURING_BREAK` | All four translated ✓ |
| 4 | Price changes in the cart | `expectedTotalPaise` → `PRICE_CHANGED` | Both call sites catch it, drop the stale price and re-quote rather than booking a total the customer never saw ✓ |
| 5 | Rental stock gone | `NOT_AVAILABLE` with `available` | Translated, **and the count is passed through** (`NOT_AVAILABLE_COUNT`) ✓ |
| 6 | Paid, but no response reached the page | Server verifies; `pay/verify` is the source of truth | The handler reloads the checkout in `catch`, so the page shows the server's state rather than assuming failure ✓ |
| 7 | Webhook arrives late | Webhook specs in `checkout-pay`, `monetization` | Status is read from the server, never inferred ✓ |
| 8 | Customer closes the payment page | `PaymentCancelled` is not shown as an error | ✓ |
| 9 | Booking expires | `BOOKING_EXPIRED`, `PAYMENT_TIME_OVER` | Both translated ✓ |
| 10 | Slot taken while the vendor accepts | `BOOKING_BAD_TRANSITION`, `SLOT_TAKEN` | Translated ✓ |
| 11 | Customer changes the event date | `CHANGE_PENDING`, `CHANGE_NOT_SUPPORTED` | Translated ✓ |
| 12 | Refund pending after cancellation | Refund specs across 14 files | Status displayed from the server |
| 13 | Deposit / balance mismatch | Server computes both | Frontend never computes money |
| 14 | No driver for a car booking | `NO_DRIVER`, `VEHICLE_NOT_AVAILABLE` | Both translated ✓ |
| 15 | Vendor adds charges, customer disputes | `CHARGE_ALREADY_ANSWERED` | Translated ✓ |

### What was added for D

The frontend's whole job here is to show the right sentence. So the test that matters is whether
**every** code has one — in both languages. `error-i18n.test.ts` now asserts that across **101
keys**: every entry in `KNOWN_ERRORS`, every HTTP-status fallback, every coupon reason, and the
offline strings.

It also checks three things a missing-key test usually misses: that the two bundles have not
drifted apart, that no "translation" is just the key or a `TODO`, and that the Hindi strings a
customer meets in a booking are actually in Devanagari rather than copied English.

**Result: 101/101 present in both.** One near-miss worth recording — `OTP_INVALID` and
`ACCOUNT_HAS_ACTIVE_BOOKINGS` looked missing on a first naive check and are not: they are i18next
plurals (`_one`/`_other`), which have no bare key. The test accounts for that.

### Not verified for D

No booking was made in a browser. Every row above is from source and from the backend suite; the
double-submit fix is reasoned and unit-tested, **not observed against a real double click**. Cases
6, 7, 8, 12 and 13 involve Razorpay, which has still never been contacted.

## E. Upload edge cases

| # | Case | Covered | Where |
|---|---|---|---|
| 1 | **0 KB file** | **Now refused before sending** | New — see below |
| 2 | Over 15 MB | `FILE_TOO_BIG` before any request | `upload.test.ts` |
| 3 | Corrupted image | Uploaded as-is; the store judges | New |
| 4 | HEIC | Decode fails → original kept, never refused by us | existing |
| 5 | Portrait with EXIF rotation | Bounded by its height once the browser has applied the rotation | New |
| 6 | PDF renamed as JPG | Not re-encoded; the store rejects it | New |
| 7 | Unsupported MIME | Never decoded, never re-encoded | New |
| 8 | Disconnect mid-upload | Real progress first, then `UPLOAD_FAILED` | New |
| 9 | Cancel then retry | A clean new request; the cancelled one stays aborted | New |
| 10 | Same image twice | Two independent uploads — the server decides duplication on the etag | New |
| 11 | One of two fails | The other still finishes | New |
| 12 | Signed URL expired | 401 → `UPLOAD_FAILED` | New |
| 13 | Cloudinary 401/403/413/500 | All four → one failure, **never the store's words or the number** | New |
| 14 | Page refresh mid-upload | **Not covered** — see below |

`apps/web` is now **55 tests** (was 45; 24 of those were the upload suite added earlier).

### The one real defect found

**A 0 KB file was sent.** `postSigned` checked the upper bound and not the lower, so a zero-byte
file — a cancelled camera, a file still syncing from cloud storage, a dead symlink — went to the
store and registered a media row with no picture in it.

Now refused before any request, as `EMPTY_FILE`, with its own sentence in both languages
(`upload.empty`, `web.upload.empty`) rather than the generic "upload failed". Mapped at all four
call sites: vendor photos, vendor documents, vehicle papers, and a customer's answer file.

### Not covered for E

- **Page refresh mid-upload.** There is nothing to resume to: the upload is in-memory and the
  signature is short-lived, so a refresh loses it. That is the current behaviour, not a tested one.
- **Nothing was uploaded through a browser.** The 34 upload tests drive the real code with a fake
  XMLHttpRequest; no file was chosen in a file picker and no byte reached Cloudinary. The live
  Cloudinary run (`SMS_MEDIA_VERIFICATION.md`) was photos and PDFs only, and **video has still
  never been uploaded**.

## Files changed

```
packages/app-shared/src/error-i18n.test.ts   new — 101 keys, both languages
apps/web/src/lib/upload-core.ts              EMPTY_FILE guard
apps/web/src/lib/upload.test.ts              +10 edge cases
apps/web/src/app/partner/{photos,documents,resources}/*View.tsx   map EMPTY_FILE
apps/web/src/components/AnswerField.tsx      map EMPTY_FILE
packages/app-shared/src/i18n/{en,hi,partner-en,partner-hi}.json   upload.empty
```

No backend, booking, payment or Cloudinary-signing logic was touched. Nothing is committed.
