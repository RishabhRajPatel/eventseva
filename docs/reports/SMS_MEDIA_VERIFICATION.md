# SMS and media verification report

**Date:** 3 November 2026

## SMS (MSG91) — deferred

Verification of the SMS/OTP path was **deferred at the owner's request** during this review and has
not been carried out. Nothing in this report should be read as evidence about it.

What is known from the code, unverified against MSG91:

- `OTP_PROVIDER` selects `console` (development) or `msg91`. Production refuses `console`.
- MSG91 credentials are parsed at boot, so a missing key stops the server rather than the first
  login of the day (`parseMsg91`, covered by `sms.spec.ts`).
- DLT templates are per language; `MSG91_TEMPLATE_ID_HI` exists so Hindi users are not sent the
  English template.
- OTP codes are peppered and hashed, never stored in the clear.
- `sms.spec.ts` asserts that the code itself is **not** written to the log — only the masked phone
  number (`9198XXXXX22`).

Outstanding before launch: a real SMS received on a real phone, in both languages, with the approved
DLT template and sender id. See `docs/LAUNCH_CHECKLIST.md` §2.

## Media (Cloudinary) — verified, including against the real account

### The signing contract — 10/10 checks

Run as `p3-cloudinary.mjs`, without any account. These matter because every other upload check in
this project ran against the local development store, and that is only evidence about production if
production signs the same thing.

| Check | Result |
|---|---|
| The signature is Cloudinary's algorithm | Parameters sorted, joined `k=v&k=v`, secret appended, SHA-1. Key order in the input does not matter; empty and undefined parameters are excluded, as Cloudinary requires |
| **The local store and Cloudinary sign an identical parameter set** | For photo, video and document alike. `LocalMediaService` extends `CloudinaryService` and overrides only where the bytes go — so the whole QA run is evidence about the production contract |
| Each kind is restricted | photo 15 MB image, video 100 MB, document 10 MB stored `type=private`. The format allow-list is **inside the signature**, so a client cannot widen it |
| Folder scoping | `eventseva/vendors/<id>/media` and `/docs`, one per vendor; customers' licences and booking answers are scoped per user and kept apart |
| Forged upload responses | The public id *and* the version are covered by the signature; a changed version, a changed id, junk and an empty signature are all refused |
| Cross-vendor theft | Another vendor's correctly signed file is refused as evidence, and a `..` traversal dressed up as the right folder is refused too |
| Private download links | Signed, `type=private`, carry an `expires_at`, and the API secret is not in the URL |
| The API never hands out the secret | The sign endpoint returns `uploadUrl, cloudName, apiKey, params, signature, maxBytes` — `apiKey` is public by Cloudinary's design, `apiSecret` never appears. A customer asking for a vendor signature is refused |
| **No built front end carries a secret** | 117 built files across the website and the admin panel scanned: no `cloudinary://` URL, no `api_secret`, no `CLOUDINARY_URL` |
| Private documents are not on the public host | They go through a signed `/download` endpoint, never `res.cloudinary.com` |

### Verified end to end in a browser (against the local store)

The upload *authorisation* model has been exercised end to end in a real browser, against a live
API, for photos, videos and PDF documents. These checks pass:

| Check | Result |
|---|---|
| Uploads require a vendor login | Customers are refused |
| The signature is per vendor | A signature issued to vendor A does not work for vendor B |
| A file cannot be registered without the store's own signature | Refused with `UPLOAD_INVALID` |
| The upload secret never reaches the browser | The server signs; the client gets a short-lived signature and an upload URL |
| Each vendor uploads only into their own folder | `eventseva/vendors/<id>/{media,docs}`, enforced on registration |
| File type and size are validated | Enforced server-side in the signed parameters, not by the client |
| Private documents stay private | KYC and vehicle papers return no URL in any list, and are refused (403) without an expiring signed link |
| Photo/video dimensions | Measured, with a fallback when the browser cannot decode the format (HEIC) |

Sources: QA suites `p4-uploads` (8 checks), `p3-security` (3 upload checks), `p4-resources`
(RC and insurance), `media.spec.ts` and `local-media.spec.ts` in the backend suite.

### Verified against the real Cloudinary account — 5/5

Run on 3 November 2026 against cloud `keidpig5`, via `p3-cloudinary-live.mjs`. A second API was
started on port 3011 with `MEDIA_STORAGE=cloudinary` so the development stack was untouched. All
three uploaded files were deleted afterwards.

| Check | Result |
|---|---|
| **Cloudinary accepts an upload signed by this codebase** | Accepted. Stored under `eventseva/vendors/<id>/media/…`, and the API registered it from Cloudinary's signed response. Every field the API needs (`public_id`, `version`, `signature`, `width`, `height`, `bytes`, `etag`, `format`, `secure_url`) was present |
| A photo is publicly deliverable | Fetched from `res.cloudinary.com` as `image/png` |
| **A document is stored private and is not publicly reachable** | Cloudinary reported `type=private`; the public delivery host answers **404** for the guessed URL |
| The admin's signed link opens it; a tampered one does not | The link returned the PDF bytes; a tampered signature answers **401** |
| A signature cannot be pointed at another vendor's folder | Keeping the issued signature but changing `folder` is refused by Cloudinary with **401** — the folder is inside the signature |

The last three are the ones worth dwelling on: Cloudinary itself enforces the folder and the private
delivery type, so the protection does not depend on EventSeva's own code being right.

Two incidental confirmations came from the run failing before it passed:

- the first attempt registered the wrong fields and the API refused it with a precise validation
  error rather than storing a half-record;
- the second attempt was refused with `MEDIA_DUPLICATE`, because the fixture's etag had been
  registered in an earlier QA run. Duplicate detection works on the real etag Cloudinary returns.

### Remaining

- **Video has not been uploaded to Cloudinary.** Photos and PDFs have. The video path uses the same
  signing code with `resource_type: video`, a 100 MB ceiling and `mp4,mov`, but Cloudinary has not
  been asked to accept one.

  The run is now scripted: `apps/backend/scripts/verify-cloudinary-video.ts`. It needs `CONFIRM=yes`,
  a `CLOUDINARY_URL`, a real short `.mp4` (`VIDEO_FILE=`) and a stack started with
  `MEDIA_STORAGE=cloudinary` and `OTP_PROVIDER=console` — the header of the script has the command.
  In one pass it signs as a vendor, uploads, checks every field the API needs is in Cloudinary's
  response, registers it, fetches the poster frame and the HLS stream from the public host, proves
  the allow-list and the folder are *inside* the signature (a PNG and another vendor's folder are
  both refused), checks the two-minute limit, then deletes the video and confirms it stopped being
  served. Nothing is left on the account.

  There is deliberately no video fixture in the repo: the check is that Cloudinary accepts a genuine
  video, which a fabricated file would not prove. Any clip off a phone will do.

- **Rotate the API secret.** It was shared in a chat transcript during this review and should be
  treated as exposed: Cloudinary → Settings → API Keys. Put the new one only in
  `apps/backend/.env` on the server and in the password manager.

  Where the old secret has been checked for, as of 3 November: it is **not** in git history and
  never was (`git log --all -S`), not in `apps/backend/.env` (the live-run values were cleared —
  `CLOUDINARY_URL` is empty again and `MEDIA_STORAGE=local`), and not in any built front end (the
  117-file scan above). It *was* left in `.claude/settings.local.json`, in a remembered shell
  command from the live run, and has been removed from there. That file is untracked and gitignored,
  so it never left this machine — but rotation is still the right call, and until it happens the
  secret should be assumed known.
