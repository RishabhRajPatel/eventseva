# Android release checklist

Two apps, built separately with EAS from `apps/customer` and `apps/partner`. Both need only the
API's HTTPS address; everything else they learn from the server.

> **Status: not yet done.** No APK or AAB has been produced in this repository, and neither app has
> been installed on a physical device against a real backend. This checklist is the work that
> remains, not a record of work completed.

## Before building

- [ ] The API is live over HTTPS and `GET /health` answers from outside the server.
- [ ] `EXPO_PUBLIC_API_URL` set to `https://api.eventseva.in` in **both** `eas.json` files.
      A build with a `localhost` or LAN address will install and then fail silently on a real phone.
- [ ] `EXPO_PUBLIC_PAYMENTS` is **not** `dev` in the production profile, or the app shows a "Test
      payment" button in the store build.
- [ ] `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` set to the real cloud name (not an API address, which is
      only for `MEDIA_STORAGE=local` in development).
- [ ] Version and build number bumped in both `app.json` files.
- [ ] Razorpay's native checkout is in the build. It needs a real (non-Expo-Go) build; the apps fall
      back to the development payment path when the native module is missing, which must not happen
      in a store build.

## Build

```bash
cd apps/customer && eas build --platform android --profile production
cd ../partner  && eas build --platform android --profile production
```

- [ ] Both builds succeed; keep the build URLs.
- [ ] Signing keys stored in EAS and **backed up**. Losing the upload key means the app cannot be
      updated on Play without Google's key reset process.

## On a physical device, against the real API

Install both builds on a real Android phone (not an emulator — the emulator will not exercise FCM
delivery or a real network drop). Work through `docs/PHONE_TEST.md`, plus:

**Customer app**
- [ ] Sign up with a real number; the OTP SMS arrives in English and in Hindi.
- [ ] Search, open a vendor, fill a dynamic booking form, see the server's price.
- [ ] Book; the vendor app receives the request as a push.
- [ ] Pay the advance through the real Razorpay checkout; the booking confirms.
- [ ] Booking status changes as the vendor acts; chat messages arrive.
- [ ] Cancel; the refund figure shown matches what the server applies.
- [ ] Account: edit profile, change language, log out, log in again.

**Vendor app**
- [ ] Register a business, add a service with pricing, upload a photo and KYC documents.
- [ ] Receive, accept and decline a booking request.
- [ ] Record cash collected on a cash booking.
- [ ] A car vendor: register a vehicle and driver, upload RC and insurance.

**Network and recovery**
- [ ] Turn aeroplane mode on mid-booking; the app says it is offline rather than appearing to
      succeed.
- [ ] Turn it off; the app recovers without a restart and without duplicating the booking.
- [ ] Kill the app during a payment, reopen it: the booking is in the right state (the server
      reconciles unconfirmed orders within ten minutes).
- [ ] Push notifications arrive with the app closed, and tapping one opens the right screen.

## Play Console

- [ ] Privacy policy URL: `https://admin.eventseva.in/privacy`.
- [ ] Account deletion URL: `https://admin.eventseva.in/account-deletion`.
- [ ] Data safety form completed honestly — the apps collect a phone number, a name, and location
      when the customer chooses to share it.
- [ ] `REVIEW_PHONE` / `REVIEW_OTP` set on the API and given to the reviewer, so Google can log in
      without receiving an SMS.
- [ ] Internal testing track first, with real testers, before production rollout.
- [ ] Staged rollout (start at 10–20%), watching crash-free rate before going to 100%.

## Record the result

When this is done, replace the status note at the top with the build ids, the device and Android
version tested on, and anything that failed.
