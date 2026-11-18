# Android QA readiness — customer and partner apps

**Date:** 2026-11-13
**Branch:** `backend-hardening` — nothing committed, nothing pushed
**Scope:** build-readiness audit and device-test preparation for `apps/customer` and `apps/partner`

**Headline: no app was installed on anything, and no test case in Phases 3 or 4 was executed.**
This machine has no Android SDK, no emulator and no connected device, so the test plans below are
*prepared*, not *run*. Every result cell in §4 and §5 reads "not run" for that reason. Nothing here
should be read as evidence that the apps work on a phone.

**Safety.** No real payment was made. No production data was read or written. Nothing was deployed
or published. No backend business logic was touched — the only repository changes in this phase are
build artefacts under gitignored `android/` directories, plus this report. A `package.json` edit
that `expo prebuild` made on its own was reverted (§1.7).

---

## 1. Phase 1 — inspection

### 1.1 Identifiers and profiles

| | Customer | Partner |
| --- | --- | --- |
| Display name | EventSeva | EventSeva Partner |
| Slug | `eventseva` | `eventseva-partner` |
| Android package | `in.eventseva.app` | `in.eventseva.partner` |
| Version | 1.0.0 | 1.0.0 |
| URL scheme | `eventseva://` | `eventseva-partner://` |
| EAS `projectId` | **absent** | **absent** |
| Native project present | yes (`android/`, gitignored) | **no** — generated during this audit |

Build profiles are the same three in both `eas.json` files: `development` (APK, dev client),
`preview` (APK, internal), `production` (AAB, `autoIncrement`, submit to `internal`/`draft`).

`appVersionSource: "remote"` means EAS owns `versionCode`. The checked-out native project still
says `versionCode 1`, which is only what a local build would stamp.

### 1.2 API base URLs and environment variables

Three variables, all public (`EXPO_PUBLIC_*`), all baked in at build time.

| Variable | development | preview | production |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_API_URL` | `http://10.0.2.2:3000` | `https://staging-api.eventseva.in` | `https://api.eventseva.in` |
| `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` | `keidpig5` | `keidpig5` | `keidpig5` |
| `EXPO_PUBLIC_PAYMENTS` | customer `dev` · **partner unset** | customer `dev` · **partner unset** | `razorpay` · **partner unset** |

Both apps also have a gitignored `.env` used by local `expo start` / `expo run:android`. Both
contain only public values — no key or secret — which is correct. Partner's `.env` sets
`EXPO_PUBLIC_API_URL` and the Cloudinary name and **not** `EXPO_PUBLIC_PAYMENTS`, so §3.1's finding
applies to local runs as well as to EAS builds.

`10.0.2.2` is the Android emulator's alias for the host, so a development build expects the API on
the host's port 3000. **A real phone cannot use that address** — it needs the machine's LAN IP
(`http://192.168.x.x:3000`), which `apps/customer/.env` documents in a comment. Since §2 means
every build will be a local debug build, this is the setting most likely to waste a tester's first
hour.

`app.config.js` in both apps throws unless `EXPO_PUBLIC_API_URL` is `https://` for the `preview`
and `production` profiles. Good guard, already in place.

### 1.3 Permissions

Identical in both apps (read from the generated `AndroidManifest.xml`, which is the real answer
rather than what `app.json` appears to ask for):

| Permission | State |
| --- | --- |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | requested, foreground only |
| `ACCESS_BACKGROUND_LOCATION` | **removed** (`tools:node="remove"`) |
| `INTERNET`, `VIBRATE`, `SYSTEM_ALERT_WINDOW` | requested |
| `READ_EXTERNAL_STORAGE` | requested, `maxSdkVersion="32"` — Android 13+ uses the system photo picker, which needs no permission |
| `CAMERA` | **removed** |
| `RECORD_AUDIO`, `READ_CONTACTS`, `WRITE_EXTERNAL_STORAGE` | **removed** |

**The camera is deliberately off.** `expo-image-picker` is configured with
`cameraPermission: false`, so the manifest strips `CAMERA` entirely. Picking an existing photo
works; taking one does not. The roadmap lists "camera and gallery permissions" as a QA item — as
built, only the gallery half can pass, and a camera test case would be testing a decision rather
than a defect. Flagged because it is a product choice someone should confirm, not a bug to file.

### 1.4 Network security

- No `res/xml/network_security_config.xml` in either app; platform defaults apply.
- `app/src/debug/AndroidManifest.xml` sets `android:usesCleartextTraffic="true"`. So a **debug**
  build can reach `http://10.0.2.2:3000`, and a **release** build cannot reach plain HTTP at all.
  That is the right split and it already works.
- Combined with §1.2's `app.config.js` guard, there is no configuration in which a store build
  talks to the API over cleartext.

### 1.5 Deep links

Both apps register a custom scheme only — `eventseva://` / `eventseva-partner://`, plus the
`exp+…` dev-client variants.

**Neither app has Android App Links.** The `android:scheme="https"` entry in the manifest is inside
`<queries>`, which is package-visibility (letting the app *open* a browser), not an intent filter
that lets a browser open the app. There is no `autoVerify`, no `android:host`, and no
`assetlinks.json` referenced anywhere.

Consequence: an `https://eventseva.in/...` link in an SMS, an email or a WhatsApp message will open
the browser, never the app. Only `eventseva://` links will. This matters for the notification and
chat test cases, and for anything that routes a user from a message back into a booking.

### 1.6 Expo doctor and dependency state

`npx expo-doctor`: **19 of 20 checks pass in both apps.** The single failure is the same in each —
*"Check that packages match versions required by installed Expo SDK"*: **20 packages are behind
their SDK 58 pins** (patch-level, e.g. `expo-location` wants `~58.0.22`, `58.0.19` is installed;
`react-native` wants `0.88.1`, `0.88.0` installed).

Not a blocker for a debug build, but it is exactly the class of drift that produces a native/JS
mismatch on a cloud build. The fix is `npx expo install --check` in each app. **Not run** — it
changes dependency versions across two apps and that is a decision, not a cleanup.

Every asset referenced by either config (icons, adaptive-icon layers, splash, notification icon,
favicon) **exists**. No missing-file build failures await.

### 1.7 Config observations worth fixing cheaply

- **`expo-location` is listed twice in both apps** — once in `app.json`, once appended by
  `app.config.js`. The resolved plugin list ends `…, "expo-notifications", "expo-video",
  "expo-location"`. The two entries carry *different* permission wording, so one of the two strings
  the team wrote is dead and which one ships is decided by array order. Harmless today; confusing
  the first time someone edits the wrong one.
- **`react-native-razorpay` ships a stale `local.properties`** inside the published package
  (`sdk.dir=/Users/vivek.shindhe/Library/Android/sdk` — the library author's Mac). Gradle reads the
  root project's copy, so it should be inert, but it is worth knowing it is there if an SDK-path
  error ever names a path nobody recognises.
- **`expo prebuild` rewrote `apps/partner/package.json`** on its own, changing the `android`/`ios`
  scripts from `expo start --android` to `expo run:android`. **Reverted** — but it will happen
  again on the next prebuild, so decide whether those scripts should just be `run:` and committed.
- **New Architecture is on** (`newArchEnabled=true`, Hermes, edge-to-edge) in both apps. See §6 for
  why that is the main unknown for payment testing.

---

## 2. Phase 2 — build results

### 2.0 Update — the SDK was installed, and the build now runs

Everything from §2.1 down was written when this machine had no Android SDK. On your go-ahead it was
installed, so that blocker is **cleared**:

| Component | State |
| --- | --- |
| `cmdline-tools` | installed at `%LOCALAPPDATA%\Android\Sdk\cmdline-tools\latest` |
| SDK licences | all 8 accepted |
| `platform-tools` | installed — **adb 1.0.41** |
| `platforms;android-36` | installed (Expo SDK 58 compiles against 36) |
| `build-tools;36.0.0` | installed |
| `ndk;27.1.12297006` | **installing** — the New Architecture compiles native code, so it is required |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | set persistently for the user |

**Where the build has got to.** With a valid `local.properties` the customer project now gets all
the way through configuration and into **61 Gradle tasks** — React Native's plugins, Expo's
autolinking and the dev-launcher plugin all apply cleanly. It then stopped on one thing: the
Android Gradle Plugin tried to auto-install the NDK mid-build and that download failed
(`InstallFailedException: Failed to install … ndk;27.1.12297006`), leaving a 1 MB stub. It is being
installed properly with `sdkmanager` instead, after which the build resumes from there.

So the standing position is: **no APK yet, and the remaining obstacle is a ~1 GB download, not
anything about the apps.** No test case in §4 or §5 has been executed either way.

**Two self-inflicted detours worth recording**, since both cost a full build cycle and both would
cost you one too:

1. `local.properties` was first written as `sdk.dir=C\:\Users\risha\...`. A Java properties file
   treats `\` as an escape, so `\r` became a carriage return and the path was corrupted — surfacing
   as the gloriously unhelpful *"The filename, directory name, or volume label syntax is
   incorrect"* from `SdkLocator.validateSdkPath`, eight minutes into a build. Use forward slashes
   (`sdk.dir=C:/Users/...`) or doubled backslashes.
2. The Gradle wrapper's bootstrap has a hardcoded 10-second connect timeout that `GRADLE_OPTS`
   cannot reach, and it kept timing out against Gradle's CDN. Fetching the distribution with `curl`
   and invoking that Gradle directly sidesteps it entirely.

### 2.1 Outcome at the time of the original audit

| | Result |
| --- | --- |
| Customer debug APK | **not produced** |
| Partner debug APK | **not produced** |
| Build artifacts | **none** |

### 2.2 Why — no Android SDK on this machine (now resolved, see §2.0)

The configuration is *valid*; the toolchain was *absent*. Evidence, not inference:

| Check | Finding |
| --- | --- |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | both unset |
| `adb` | not on `PATH`; `adb.exe` found **nowhere** on C: or D: |
| `platform-tools` directory | **not present on any drive** (recursive search, both filesystem drives) |
| Android Studio | not installed in any standard location |
| `%USERPROFILE%\.android` | exists but holds only `cache` and `analytics.settings` — **no AVDs** |
| `android/local.properties` | absent in both apps, so no `sdk.dir` either |

What *is* present: **JDK 17.0.8 (Temurin)** at `JAVA_HOME` — though not on `PATH`, so it has to be
added before `gradlew` will run at all — and a populated 1.6 GB Gradle cache with six distributions
(7.3.3 through 9.4.1), which is why this looked at first glance like a machine that had built
Android before. It has not: Gradle caches here are from JVM work, and the SDK that an Android build
needs is simply not installed.

### 2.3 What was actually attempted

A real attempt was made rather than a judgement from reading files:

1. `gradlew :app:assembleDebug` in `apps/customer/android` — failed in the **wrapper bootstrap**,
   before any build logic: `Downloading … gradle-9.4.1-bin.zip failed: timeout (10000ms)`. The
   wrapper's 10-second connect timeout is hardcoded and `GRADLE_OPTS` does not reach it. Network
   itself is fine (`npm ping` → PONG, `curl https://services.gradle.org/distributions/` → 200), so
   this was a slow first connection to that CDN, not an offline machine.
2. The distribution was fetched directly (138 MB) and the wrapper pointed at the local copy, which
   got Gradle running properly.
3. The build then started properly (daemon up at 14:08:09, JDK 17 Temurin) and spent **~35 minutes
   in dependency resolution without ever creating `app/build/`**, i.e. still fetching its Maven
   classpath, never reaching a single build task. It was stopped at that point.

**Be precise about what that last step does and does not show.** The build was *stopped*, not
*failed on the SDK* — the daemon log (`~/.gradle/daemon/9.4.1/daemon-11448.out.log`) contains no
`SDK location not found`, because configuration never completed. So the proof that no APK can be
produced here is §2.2's filesystem evidence — there is no SDK, on any drive, to be found — and not
a Gradle error message. The Android Gradle Plugin cannot bootstrap an SDK for itself, so the
outcome is not in doubt; but I did not watch it say so, and this report should not imply otherwise.

The wrapper edits made for step 2 have been reverted, so `gradle-wrapper.properties` is back to the
upstream URL with `validateDistributionUrl=true`.

`apps/partner` was never going to get further: it had no `android/` directory and the same SDK is
missing for it.

### 2.4 What the config *does* prove

`npx expo prebuild --platform android --no-install` **succeeded for the partner app**, generating a
complete native project from scratch. That is a real result: every config plugin applies cleanly,
the manifest merges, and the two apps' configurations are not what is standing between you and an
APK. Only the SDK is.

That generated `apps/partner/android/` **has been left in place** — it is gitignored, it is exactly
what `expo run:android` would produce, and §1.3–§1.5's partner findings were read out of it. Delete
it freely; prebuild regenerates it.

### 2.5 To unblock, in order

```powershell
# 1. Java on PATH (already installed, just not exposed)
setx PATH "%JAVA_HOME%\bin;%PATH%"

# 2. Android SDK — either Android Studio (gives you the emulator too), or just the CLI tools:
#    https://developer.android.com/studio#command-line-tools-only
setx ANDROID_HOME "%LOCALAPPDATA%\Android\Sdk"
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0" "emulator"
sdkmanager "system-images;android-35;google_apis;x86_64"   # google_apis, for Play-services push
avdmanager create avd -n eventseva -k "system-images;android-35;google_apis;x86_64"

# 3. Then, per app:
cd apps/customer && npx expo run:android      # prebuild + assemble + install
cd ../partner    && npx expo run:android
```

The cloud route is blocked separately and needs your Expo account: both apps lack
`extra.eas.projectId`, so `eas build` cannot start until `npx eas-cli@latest init` is run in each.

---

## 3. Blockers

Ordered by what stops work soonest.

| # | Blocker | Blocks | Needs |
| --- | --- | --- | --- |
| 1 | ~~No Android SDK~~ — **cleared** (§2.0); the build toolchain is installed and the build runs | — | NDK download to finish |
| 1b | **No emulator image and no connected device** | all of Phases 3 and 4 | `sdkmanager "emulator" "system-images;android-36;google_apis;x86_64"` + an AVD, **or** a phone on USB |
| 2 | **No EAS `projectId` in either app** | every cloud build and `eas submit` | your Expo account; `eas init` ×2 |
| 3 | **Partner app has no `EXPO_PUBLIC_PAYMENTS`** | safe partner payment QA — see §3.1 | a two-line `eas.json` edit, your call |
| 4 | **No `google-services.json`** in either app | every push-notification test case | Firebase console download ×2 |

### 3.1 Blocker 3 in detail — partner QA would hit live Razorpay

`choosePaymentPath` (`apps/partner/src/lib/payments.ts:19`) is:

```ts
return mode === 'dev' || !hasNativeCheckout ? 'dev' : 'razorpay';
```

The customer app pins `EXPO_PUBLIC_PAYMENTS=dev` in its `development` and `preview` profiles.
**The partner app sets it in no profile and not in its `.env` either.** `react-native-razorpay` is
a partner dependency and will be present in any dev-client or preview build, so `hasNativeCheckout`
is true, `mode` is `undefined`, and the path chosen is `razorpay` — a real checkout, for featured-
listing purchases, from a build pointed at staging.

This collides directly with "no real payments" for the vendor-app QA phase. The fix is adding
`"EXPO_PUBLIC_PAYMENTS": "dev"` to the partner `development` and `preview` envs. **Not applied** —
`eas.json` decides what a build does and that is your call, as it was in the previous report.

### 3.2 Blocker 4 in detail — push degrades safely

Worth knowing before anyone chases it as a bug: both apps already handle the missing Firebase file
properly. `registerForPush` catches the initialisation failure and returns `'unsupported'`
(`apps/*/src/lib/push.ts`), and both suites have a test that drives exactly that error. The FCM
meta-data is already wired into both manifests (channel `bookings`, icon, colour). So a debug APK
without `google-services.json` **runs fine and simply has no push** — it will not crash, and every
non-push test case is unaffected.

---

## 4. Phase 3 — device test plan (prepared, NOT run)

**Every row below is unexecuted.** They are written so a tester can work straight down them once
§3's blocker 1 is cleared.

Preconditions for all rows: a debug APK built per §2.5; backend reachable (`docker start
eventseva-db`, API on `:3000`); `EXPO_PUBLIC_API_URL` set to the **LAN IP** if testing on a
physical phone (§1.2); `EXPO_PUBLIC_PAYMENTS=dev` for both apps (§3.1).

### 4.1 Customer app

| # | Case | What to confirm | Result |
| --- | --- | --- | --- |
| C1 | Login / OTP | SMS arrives, autofill, resend timer, wrong code, per-IP limit | not run |
| C2 | Search and filters | city/area/category/price/rating round-trip; empty state | not run |
| C3 | Vendor details | photos, video playback, reviews, service list | not run |
| C4 | Booking form | required answers, quantity bounds, date/time limits, live quote | not run |
| C5 | Cart | two vendors, line removal, rollback when one line is short | not run |
| C6 | Booking confirmation | status, advance shown, respond-by timer | not run |
| C7 | Payment (test mode) | `PAYMENTS=dev` path; success, failure, user-cancel | not run |
| C8 | **Retry after a dropped payment** | background mid-payment, kill, reopen, retry → **exactly one booking** | not run |
| C9 | Cancellation / reschedule | tier-correct refund, new time honoured, conflicts refused | not run |
| C10 | Chat | send/receive, ordering, unread badge | not run |
| C11 | Notifications | needs §3's blocker 4 | not run |
| C12 | Profile and permissions | location grant/deny, gallery grant/deny; **camera is absent by design (§1.3)** | not run |

C8 is the one to run first. It is the runtime half of the idempotency work in
`P0_PASS_2_REPORT.md`: the guards added there are static checks over source, and nothing has yet
proved the app behaves correctly on a real retry.

### 4.2 Partner app

| # | Case | What to confirm | Result |
| --- | --- | --- | --- |
| V1 | Login and onboarding | OTP, profile creation, category pick, approval-pending state | not run |
| V2 | Service configuration | create/edit, required fields, category template limits | not run |
| V3 | Dynamic pricing | rate plans, weekend/peak adjustments, GST gate on GSTIN | not run |
| V4 | Availability | block/unblock a day, slot conflicts, the vendor calendar | not run |
| V5 | Booking accept / reject | timers, customer-side reflection, reject reason | not run |
| V6 | Rental inventory | add/edit items, stock, repair quantity, **cutting stock below committed → `STOCK_COMMITTED`** | not run |
| V7 | Earnings and payouts | ledger, commission dues, payout states | not run |
| V8 | Rental fulfilment | handover codes, dispatch, return, damage/missing charges | not run |
| V9 | Featured listing purchase | **blocked by §3.1 until `PAYMENTS=dev` is set** | not run |
| V10 | Staff/driver resources | add, verify, **standing one down while booked → `RESOURCE_BOOKED`** | not run |

V6 and V10 exercise, from the UI, the two guards added in `NEXT_RELEASE_READINESS_REPORT.md`.
Worth running early: they are covered by backend tests but have never been seen through a screen.

---

## 5. Phase 4 — quality checks (prepared, NOT run)

| # | Check | Specific risk to look for | Result |
| --- | --- | --- | --- |
| Q1 | Small and large screens | 5" at 1.3× font; 7"+ tablet (`supportsTablet` is iOS-only — Android tablets get the phone layout) | not run |
| Q2 | Android back navigation | `predictiveBackGestureEnabled: false` and `enableOnBackInvokedCallback="false"` — legacy back, deliberately. Check back out of a booking flow discards cleanly | not run |
| Q3 | Background and resume | resume mid-booking and mid-payment; session still valid | not run |
| Q4 | Network disconnect / reconnect | aeroplane mode mid-booking; queued retries must not double-book (ties to C8) | not run |
| Q5 | Permission denial and re-grant | deny location and photos, then grant from settings; app stays usable throughout | not run |
| Q6 | App restart during booking | kill from recents mid-flow; no orphaned hold, no duplicate | not run |
| Q7 | Keyboard overlap | long forms, the OTP field, chat input | not run |
| Q8 | Image and video performance | vendor galleries, `expo-video` playback, scroll smoothness, memory | not run |
| Q9 | Crash and memory | logcat clean across the whole pass; watch New-Architecture interop (§6) | not run |
| Q10 | Hindi throughout | Devanagari fonts, date/number formatting, text that outgrows its box | not run |

---

## 6. Remaining release risks

1. **New Architecture with a legacy payment SDK.** Both apps run `newArchEnabled=true` (Fabric /
   TurboModules) while `react-native-razorpay@3.0.0` is an old-architecture native module reached
   through the interop layer. Nothing here says it is broken — but it is the single highest-value
   thing to verify on a real device, because it is the one place where a config that compiles can
   still fail at runtime, and it is in the payment path.
2. **No Android App Links (§1.5).** Any plan that routes users from an SMS or email `https://` link
   into the app does not currently work. Needs intent filters with `autoVerify` plus an
   `assetlinks.json` on the domain.
3. **Dependency drift (§1.6).** 20 packages behind their SDK 58 pins in each app.
4. **Camera is disabled (§1.3).** Confirm that is intended before QA files it as a defect.
5. **`versionCode` is managed remotely** but the local native project says `1`. Harmless until
   someone sideloads a local build over a store build and wonders why it will not install.
6. **Everything in Phases 3 and 4 is unverified.** No case has been executed. The apps' JS-side
   suites are green (customer 146/146, partner 146/146, both typechecks clean), which is evidence
   about the code and none at all about the product on a phone.

---

## 7. Decisions needed

1. **Install the Android SDK on this machine, or supply a device?** Everything downstream waits on
   this. §2.5 has the commands; it is a multi-gigabyte install, so it is not something to do
   without your say-so.
2. **`eas init` for both apps** — needs your Expo account.
3. **Set `EXPO_PUBLIC_PAYMENTS=dev` for the partner app** (§3.1). Until then, partner payment QA
   cannot be done without real money.
4. **Download `google-services.json`** for both apps, or accept that push is out of scope this
   round.
5. **`npx expo install --check`** to clear the dependency drift — changes versions in two apps.
6. **Confirm the camera is meant to be off** (§1.3).

**Nothing was committed or pushed. No app was installed on any device or emulator. No test case in
§4 or §5 was executed. No real payment was made.**
