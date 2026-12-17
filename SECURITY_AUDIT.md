# EventSeva security audit

**Date:** 2026-11-19 · **Method:** probes against the running API and the real database, plus a
dependency audit of the workspace. Nothing below is inferred from reading code — every verdict is
an answer the server actually gave.

---

## 1. Runtime probes — 14/14 PASS

### Injection and object-level authorization

| Check | Result | Evidence |
| --- | --- | --- |
| SQL injection through search | **PASS** | four payloads (`' OR 1=1 --`, `'; DROP TABLE bookings; --`, URL-encoded, `admin'--`) — no 500, no SQL in any response, and the table is still there afterwards |
| **IDOR across booking sub-resources** | **PASS** | a second customer was refused on all four of `/bookings/:id`, `/rental`, `/handover-code`, `/cancel-preview` |
| Mass assignment on profile update | **PASS** | `{role: 'admin', isAdmin: true}` → 400 *"property role should not exist; property isAdmin should not exist"* |

The IDOR row matters most: it is not enough that the main booking route checks ownership — the
sub-resources hang off the same id, and `handover-code` is the one that would let a stranger take
delivery of someone else's rental.

### Token lifecycle

| Check | Result | Evidence |
| --- | --- | --- |
| Tampered token | **PASS** | 401 |
| Empty bearer | **PASS** | 401 |
| Expiry present | **PASS** | **15 minutes**; claims are `sub, sid, app, iat, exp, aud` |
| Nothing sensitive in the payload | **PASS** | ids, app and timestamps only — no phone, email or secret |
| Real signing algorithm | **PASS** | `HS256` — not `none` |
| **Logout invalidates server-side** | **PASS** | logout 204, then reusing the same token → **401** |

That last one is the difference between a logout that clears local storage and a logout that
actually ends the session: a copied token stops working.

### Transport and error hygiene

| Check | Result | Evidence |
| --- | --- | --- |
| No server banner | **PASS** | `x-powered-by` absent |
| MIME sniffing blocked | **PASS** | `nosniff` |
| HSTS | **PASS** | `max-age=31536000; includeSubDomains` |
| Errors leak no stack or SQL | **PASS** | bad uuid → `{"error":{"code":"VALIDATION",…}}` and nothing else |
| Unknown route | **PASS** | clean 404 |

### Carried over from earlier phases (same method, already evidenced)

OTP rate limiting per phone **and** per IP · `X-Forwarded-For` deliberately untrusted · admin RBAC
(verifier 403 / super 200 / anonymous 401) · forged payment signature rejected · webhook rejected
without and with a wrong signature · client cannot dictate a payment amount · handover codes are
single-use and phase-scoped · no secrets committed (only `.env.example` files are tracked).

---

## 2. Dependency audit — 28 advisories

`pnpm audit`: **9 high, 13 moderate, 6 low.**

| Package | Severity | Where | Note |
| --- | --- | --- | --- |
| **node-forge** | **8 high**, 7 moderate, 6 low | `apps/customer` | RSA PKCS#1 v1.5 signature verification accepts forged signatures |
| **zod** | 1 high | `apps/admin` | memory exhaustion on oversized constrained input |
| glob | 1 moderate | `apps/backend` | AbortSignal cancellation bypass |
| minimatch | 1 moderate | backend, admin | ReDoS via glob parts |
| next | 2 moderate | `apps/admin` | cache leak / information disclosure across root params |

**node-forge is not a direct dependency and is not in the shipped app.** Traced with `pnpm why`:

```
expo 58.0.17 → @expo/cli 58.1.14 → node-forge 1.4.0
                                 → @expo/code-signing-certificates 0.0.7 → node-forge 1.4.0
```

`@expo/cli` is **build-time tooling** — it does not get bundled into the APK. The exposure is a
developer or CI machine running Expo commands, not a customer's phone. Real, but a different
severity in practice than "8 high in the mobile app" sounds. It cannot be fixed directly either:
it moves when Expo bumps it, which is one more argument for closing the SDK 58 drift (customer is
20 packages behind, partner 21).

**The two `next` advisories are already fixed** — patched in `>= 16.4.5`, and the branch
`chore/next-security-upgrade` moves both web and admin to **16.4.6**. Merging that closes them.

---

## 3. Android permissions

Audited from the generated manifests, with the source of each permission traced:

**Effective set (both apps):** `INTERNET`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`,
`READ_EXTERNAL_STORAGE` (capped at `maxSdkVersion=32`), `VIBRATE`, `SYSTEM_ALERT_WINDOW`.

**Removed via `tools:node="remove"`:** `RECORD_AUDIO`, `READ_CONTACTS`,
`ACCESS_BACKGROUND_LOCATION`, `WRITE_EXTERNAL_STORAGE`, `CAMERA`.

- **CAMERA** comes only from `expo-image-picker`, and `app.json` sets `"cameraPermission": false`
  deliberately. Confirmed against usage: **no `launchCameraAsync` call exists in either app** — all
  six call sites use `launchImageLibraryAsync`. Correct as it stands; enabling it would add a
  permission nothing uses.
- **SYSTEM_ALERT_WINDOW** comes from no dependency at all — it is in Expo's prebuild template
  (`@expo/config-plugins/.../withAndroidBaseMods.js:59`), under a comment reading *"OPTIONAL
  PERMISSIONS, REMOVE WHATEVER YOU DO NOT NEED"*. **Recommended for removal from release builds**,
  with one caveat worth testing rather than assuming: React Native's own debug manifest also
  declares it for the dev overlay, and `blockedPermissions` applies `tools:node="remove"` to the
  merged manifest — so it must be verified that the dev menu still works afterwards.

**Cleartext HTTP is correctly variant-scoped:** neither `main` manifest sets
`usesCleartextTraffic`, so release builds are HTTPS-only by platform default; only
`app/src/debug/AndroidManifest.xml` enables it, for `http://10.0.2.2:3000`.

---

## 4. Open items

| Item | Status |
| --- | --- |
| node-forge (8 high, build-time only) | **open** — needs an Expo SDK bump |
| zod high in `apps/admin` | **open** — not yet triaged |
| glob / minimatch moderate | **open** — both are tooling-level |
| Next.js moderates | **fixed on `chore/next-security-upgrade`**, not merged |
| `SYSTEM_ALERT_WINDOW` in release | **open** — product decision + a dev-menu check |
| Frontend token storage, deep-link authorization | **NOT TESTED** — needs the apps running on a device |
| CORS behaviour under a real origin | **NOT TESTED** — the API is same-origin behind a rewrite in both panels |
