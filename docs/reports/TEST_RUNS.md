# Test and run log

**Date:** 3 November 2026 · **Machine:** Windows 11, Node v22.14.0, PostgreSQL 16 in Docker

Everything executed in this round, what each thing proves, and — the part that matters when reading
a green tick — what it does not. Written after the `app-shared` extraction and the website landed,
because those two moved code that four front ends depend on and a passing count alone would not say
whether the apps still build.

The platform this ran on is not the platform it ships on. CI is `ubuntu-24.04` (`ci.yml`), the API
image is `node:22-slim`. That difference accounts for one of the results below and nothing else.

## 1. Typecheck — every workspace, clean

`pnpm -r lint` (`tsc --noEmit`, plus eslint for the admin panel and the website) across all seven
workspaces: **exit 0**. Run again after the website fix in §5: still clean.

## 2. Test suites that need no database

| Workspace | Tests | Result |
|---|---|---|
| `packages/app-shared` | 17 | pass |
| `packages/core` | — | **no test script**; this package is built, not tested |
| `apps/admin` | 77 | pass |
| `apps/customer` | 144 | pass |
| `apps/partner` | 146 | pass |
| `apps/web` | 19 → **21** | pass (two added in §5) |

**405 tests, all passing.** The customer and partner counts are the ones worth noting: both apps now
re-export their form, cart, money and calendar logic from `app-shared` instead of owning a copy, and
both suites pass **unchanged** — which is the claim the extraction rests on.

`@eventseva/core` having no tests is not a gap worth filling: it is a file of shared constants.

## 3. The backend suite — did not complete on this machine

34 spec files, each against a real database and real HTTP.

**First run: aborted after 17 suites.** All 17 passed; then the process died:

```
PASS test/travel.spec.ts (14.833 s)
Assertion failed: handle->flags & UV_HANDLE_LISTENING, file c:\ws\deps\uv\src\win\tcp.c, line 400
Exit status 3221226505
```

That is a native abort (`0xC0000409`), not a test failure. The assertion lives in
`deps/uv/src/win/tcp.c` — a **Windows-only** source file, not compiled into the Linux build that CI
and production use, so this cannot occur where the code actually runs.

The mechanism is the harness, not a route. `test/helpers.ts` calls `app.init()`, not `app.listen()`,
so Nest never binds a port; supertest binds an ephemeral one per request and closes it immediately
after. Across 34 suites that is an enormous number of listen/close cycles, and the assertion is
libuv objecting to an accept on a handle that has stopped listening — a race in rapid bind and
teardown on Windows.

**So the defect is absent. The evidence is too.** These 17 never ran:

`account` · `admin-2fa` · `booking-rules` · `cash` · `categories` · `concurrency` · `db-docs` ·
`engine-catalog` · `invoices-reports` · **`local-media`** · `me-catalog` · **`media`** ·
**`production-config`** · `push` · `settings-cache` · `sms` · `url-security`

The three in bold cover exactly the work committed earlier today — the local media store and the
boot-time configuration guards. **§8 is the re-run: it completed, and all three passed.**

The durable fix is to stop running this suite on Windows and run it in the `node:22-slim` container
against the same Docker Postgres, which is what CI does anyway. Not done yet.

## 4. The apps, actually running

Not launched — driven. All five started from the README's instructions against the Docker database.

| | Port | Driven with |
|---|---|---|
| API | 3000 | `/health` → `{"ok":true}`; `/v1/categories` and `/v1/cities` returning real rows |
| Admin panel | 3001 | `/login`, `/privacy`, `/account-deletion` — all 200 |
| Website | 3002 | `/`, `/search`, `/packages`, `/help`, `/login`, `/partner/login` — all 200 |
| Customer app | 8081 | Metro bundled `expo-router/entry.bundle` → **200, 6,128,580 bytes** |
| Partner app | 8082 | Metro bundled `expo-router/entry.bundle` → **200, 6,128,515 bytes** |

The two bundles are the meaningful check after the `app-shared` extraction: both apps still compile
end to end. Without a device or emulator that is as far as the apps can be taken here — see
`PHONE_TEST.md` for what still needs a real phone.

`apps/customer/.env` had an empty `EXPO_PUBLIC_API_URL`, so that app could not have reached the API
at all; it and both `EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME` values were pointed at `http://localhost:3000`
for this run, since the API runs `MEDIA_STORAGE=local` and the Cloudinary cloud name would 404 every
photo. Originals kept as `.env.bak`. These are localhost values: a real phone needs the LAN address.

## 5. What driving the website found

A bug none of the suites caught, because no suite asks for a URL a human might mistype.

Every public dynamic route answered **500 where it should have answered 404**, for an id that was
not a UUID:

| URL | Before | After |
|---|---|---|
| `/vendors/junk-id` | 500 | 404 |
| `/rent/junk-id` | 500 | 404 |
| `/book/junk-id/also-junk` | 500 | 404 |
| `/book/junk-id/slot` | 500 | 404 |
| `/vendors/00000000-…-000000000000` | 404 | 404 (unchanged) |
| `/`, `/search`, `/packages`, `/help`, `/login`, `/partner/login` | 200 | 200 (unchanged) |

The intent was already written down — *"an id someone made up is a missing page, not an error"* — but
the check only caught the API's 404. The API is more precise than that: **400** for a value that
could not name anything, **404** for one that could but does not. Four pages knew the second and not
the first, so a stale link or a crawler got a 500, which a search engine reads as a broken site
rather than a missing page.

Fixed in `2aac5bb` by checking the id's shape at the one place all four pages already go through,
which also saves a request that could only fail. Deliberately narrow: the API's other 400s mean a
real mistake in the query we sent and still surface as errors. Two tests added (`src/lib/ids.test.ts`),
the rule kept in a module free of `next/*` imports so it can be tested directly — the same reason
`proxy-rules.ts` sits beside `proxy.ts`.

## 6. The Cloudinary video check — written, not yet run

`apps/backend/scripts/verify-cloudinary-video.ts` typechecks, and its guards were exercised: it exits
2 without `CONFIRM=yes`, and reports clearly on a missing `VIDEO_FILE` or a malformed
`CLOUDINARY_URL`. **The upload path itself has not executed** — that needs the account's credentials
(rotate first) and a real `.mp4`. See `SMS_MEDIA_VERIFICATION.md`.

## 7. What none of this proves

- **Razorpay.** Still never contacted. Blockers 1–3 in `GO_NO_GO.md` are untouched by this round.
- **MSG91.** Still deferred; no real SMS sent.
- **Android.** No APK built, no device. Metro bundling is not the same as an app running on a phone.
- **17 backend specs**, listed in §3, did not execute on this machine.
- **Nothing was driven as a logged-in user.** §4 is unauthenticated HTTP status codes and server-rendered
  HTML. No booking was made, no payment taken, no vendor configured through a browser in this round —
  those paths are covered by the backend suite and by earlier browser runs, not by this one.
- **Status codes are not screenshots.** A 200 means the page rendered without throwing, not that it
  looks right.

## 8. Second backend run — clean, and the crash did not come back

```
Test Suites: 1 skipped, 33 passed, 33 of 34 total
Tests:       2 skipped, 330 passed, 332 total
Time:        512.6 s
exit 0
```

The abort in §3 did not recur, which settles the reading there: a race in Windows' rapid bind and
teardown, not a defect in any spec. The one skipped suite is `db-docs.spec.ts`, which skips itself.

The three specs §3 called out as unverified all ran and passed:

```
PASS test/media.spec.ts (10.879 s)
PASS test/local-media.spec.ts
PASS test/production-config.spec.ts
```

So the backend is green on this machine — it simply takes two attempts to get there, and that is
worth fixing by running the suite in the `node:22-slim` container rather than on Windows.
