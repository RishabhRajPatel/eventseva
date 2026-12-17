// Live check of the video upload path against the real Cloudinary account. Photos and PDFs were
// verified on 3 November 2026 (docs/reports/SMS_MEDIA_VERIFICATION.md); video was the one kind
// Cloudinary had never been asked to accept. This is that run, kept in the repo so it can be run
// again after a secret rotation or a change to UPLOAD_RULES.
//
// It uploads to — and then deletes from — a real account, so it refuses to start without CONFIRM=yes.
// Point it at a stack started with MEDIA_STORAGE=cloudinary, the same CLOUDINARY_URL, and
// OTP_PROVIDER=console (it logs in as a vendor the way the Partner app does). Run it on staging or a
// scratch API, never against production data:
//
//   CONFIRM=yes \
//   CLOUDINARY_URL='cloudinary://<key>:<secret>@<cloud>' \
//   VIDEO_FILE=/path/to/clip.mp4 \
//   SMOKE_API_URL=http://localhost:3011 \
//   SMOKE_LOGS='docker compose logs api' \
//   pnpm --filter @eventseva/backend exec tsx scripts/verify-cloudinary-video.ts
//
// VIDEO_FILE must be a real mp4 or mov under 100 MB and under two minutes — any short clip off a
// phone will do. There is no fixture in the repo because the point of the check is that Cloudinary
// accepts a genuine video file, which a fabricated one would not prove.
import { execSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { MAX_VIDEO_SEC, UPLOAD_RULES } from '../src/media/cloudinary.service';

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
};
if (process.env.CONFIRM !== 'yes') {
  console.error('This uploads to a real Cloudinary account. Re-run with CONFIRM=yes.');
  process.exit(2);
}
const API = (process.env.SMOKE_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const LOGS = process.env.SMOKE_LOGS ?? 'docker compose logs api';
const VIDEO_FILE = need('VIDEO_FILE');

/** cloudinary://<api_key>:<api_secret>@<cloud_name> — the same shape the API parses at boot. */
const parsed = /^cloudinary:\/\/(\d+):([^@]+)@(.+)$/.exec(need('CLOUDINARY_URL'));
if (!parsed) throw new Error('CLOUDINARY_URL must look like cloudinary://<key>:<secret>@<cloud>');
const [, API_KEY, , CLOUD] = parsed;

let passed = 0;
const step = (name: string) => console.log(`\n▶ ${name}`);
function check(cond: unknown, what: string, extra?: unknown) {
  if (!cond) {
    console.error(`✗ ${what}`, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600));
    process.exit(1);
  }
  passed++;
  console.log(`  ✓ ${what}`);
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.headers ?? {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}
const ok = async (method: string, path: string, opts: Parameters<typeof call>[2] = {}, want = [200, 201, 204]) => {
  const r = await call(method, path, opts);
  if (!want.includes(r.status)) {
    console.error(`✗ ${method} ${path} → ${r.status}`, JSON.stringify(r.body).slice(0, 600));
    process.exit(1);
  }
  return r.body;
};

const mobile = () => `98${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;

function otpFromLog(phone: string): string {
  const masked = `${phone.slice(0, 5)}XXXXX${phone.slice(-2)}`;
  const log = execSync(LOGS, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const hits = [...log.matchAll(new RegExp(`OTP for ${masked.replace('+', '\\+')}: (\\d{4,8})`, 'g'))];
  if (!hits.length) throw new Error(`no OTP in log for ${masked} — is OTP_PROVIDER=console and SMOKE_LOGS right?`);
  return hits[hits.length - 1][1];
}

async function loginPartner() {
  const phone = `+91${mobile()}`;
  await ok('POST', '/v1/auth/otp/send', { body: { phone } });
  await new Promise((r) => setTimeout(r, 300));
  const res = await ok('POST', '/v1/auth/otp/verify', { body: { phone, code: otpFromLog(phone), app: 'partner' } });
  return res.accessToken as string;
}

/** One multipart upload to Cloudinary, exactly as the app does it: the signed params, plus api_key. */
async function uploadToCloudinary(uploadUrl: string, params: Record<string, string | number>, signature: string, file: Buffer, filename: string) {
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  form.append('api_key', API_KEY);
  form.append('signature', signature);
  form.append('file', new Blob([new Uint8Array(file)]), filename);
  const res = await fetch(uploadUrl, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

async function head(url: string) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  return { status: res.status, type: res.headers.get('content-type') ?? '' };
}

async function main() {
  const video = readFileSync(VIDEO_FILE);
  const ext = extname(VIDEO_FILE).slice(1).toLowerCase();
  check(UPLOAD_RULES.video.formats.split(',').includes(ext), `VIDEO_FILE is an allowed format (${UPLOAD_RULES.video.formats})`, ext);
  check(video.length <= UPLOAD_RULES.video.maxBytes, `VIDEO_FILE is within ${UPLOAD_RULES.video.maxBytes / 1024 / 1024} MB`, video.length);

  step('Vendor signs up and asks for a video signature');
  const token = await loginPartner();
  await ok('PATCH', '/v1/me', { token, body: { name: 'Raj Kumar' } });
  const cats = (await ok('GET', '/v1/categories')).items as { id: number; slug: string }[];
  const dj = cats.find((c) => c.slug === 'dj');
  check(dj, 'DJ category is visible', cats.map((c) => c.slug));
  const vendor = await ok('POST', '/v1/partner/vendor', {
    token,
    body: { businessName: 'Raj DJ Sound', categoryId: dj!.id, cityId: 1, area: 'Civil Lines', address: '12 MG Marg, Civil Lines', lat: 25.4484, lng: 81.8406, about: 'Wedding DJ with lights and sound for sangeet and baraat since 2012.' },
  });
  check(vendor.id, 'vendor profile created');

  const sign = await ok('POST', '/v1/partner/uploads/sign', { token, body: { kind: 'video' } });
  check(sign.uploadUrl === `https://api.cloudinary.com/v1_1/${CLOUD}/video/upload`, 'the signature points at Cloudinary video upload', sign.uploadUrl);
  check(sign.params.allowed_formats === UPLOAD_RULES.video.formats, 'the format allow-list is in the signed params', sign.params);
  check(sign.params.folder === `eventseva/vendors/${vendor.id}/media`, "the folder is this vendor's own", sign.params.folder);
  check(sign.params.type === undefined, 'a video is not private (unlike a document)', sign.params);
  check(sign.maxBytes === UPLOAD_RULES.video.maxBytes, 'the size ceiling is 100 MB', sign.maxBytes);
  check(!JSON.stringify(sign).includes('api_secret') && sign.apiSecret === undefined, 'the API secret is not in the response');

  step('Cloudinary accepts the signed video');
  const up = await uploadToCloudinary(sign.uploadUrl, sign.params, sign.signature, video, basename(VIDEO_FILE));
  check(up.status === 200, 'Cloudinary accepted the upload', up);
  const r = up.body;
  check(r.resource_type === 'video', 'it was stored as a video', r.resource_type);
  check(String(r.public_id).startsWith(`eventseva/vendors/${vendor.id}/media/`), 'it landed in the vendor folder', r.public_id);
  for (const field of ['public_id', 'version', 'signature', 'width', 'height', 'bytes', 'duration', 'etag', 'format', 'secure_url']) {
    check(r[field] !== undefined && r[field] !== null, `the response carries ${field}`, r[field]);
  }
  check(r.duration <= MAX_VIDEO_SEC, `the clip is within ${MAX_VIDEO_SEC / 60} minutes`, r.duration);

  step('The API registers Cloudinary’s own response');
  const durationSec = Math.round(r.duration);
  const registered = await ok('POST', '/v1/partner/media', {
    token,
    body: { publicId: r.public_id, version: r.version, signature: r.signature, type: 'video', width: r.width, height: r.height, bytes: r.bytes, durationSec, etag: r.etag },
  });
  check(registered.id, 'the video is registered and pending review', registered);
  check(registered.type === 'video' && registered.durationSec === durationSec, 'type and duration are stored', registered);

  step('It is deliverable from the public host');
  const poster = await head(`https://res.cloudinary.com/${CLOUD}/video/upload/so_1,w_600,c_limit,f_auto,q_auto/${r.public_id}.jpg`);
  check(poster.status === 200 && poster.type.startsWith('image/'), 'the poster frame renders', poster);
  const stream = await head(`https://res.cloudinary.com/${CLOUD}/video/upload/sp_auto/${r.public_id}.m3u8`);
  check(stream.status === 200, 'the adaptive (HLS) stream is served', stream);

  step('What the signature pins down, Cloudinary enforces');
  // The allow-list lives inside the signature, so the same signature cannot be spent on a PNG.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const wrongFormat = await uploadToCloudinary(sign.uploadUrl, sign.params, sign.signature, png, 'not-a-video.png');
  check(wrongFormat.status >= 400, 'a format outside the allow-list is refused', wrongFormat.status);
  // The folder is inside the signature too, so it cannot be re-aimed at another vendor.
  const elsewhere = await uploadToCloudinary(
    sign.uploadUrl,
    { ...sign.params, folder: 'eventseva/vendors/00000000-0000-0000-0000-000000000000/media' },
    sign.signature,
    video,
    basename(VIDEO_FILE),
  );
  check(elsewhere.status === 401, "a signature cannot be pointed at another vendor's folder", elsewhere.status);

  step('The API’s own limits still apply');
  const tooLong = await call('POST', '/v1/partner/media', {
    token,
    body: { publicId: r.public_id, version: r.version, signature: r.signature, type: 'video', width: r.width, height: r.height, bytes: r.bytes, durationSec: MAX_VIDEO_SEC + 1, etag: `${r.etag}ff` },
  });
  check(tooLong.status >= 400 && tooLong.body?.error?.code === 'VIDEO_TOO_LONG', 'a clip over two minutes is refused', tooLong.body);

  step('Deleting the video removes it from Cloudinary');
  await ok('DELETE', `/v1/partner/media/${registered.id}`, { token });
  // destroy() is best effort and invalidates the CDN copy, which is not instant; poll briefly.
  let gone = poster.status;
  for (let i = 0; i < 10 && gone === 200; i++) {
    await new Promise((res) => setTimeout(res, 3000));
    gone = (await head(`https://res.cloudinary.com/${CLOUD}/video/upload/so_1,w_600,c_limit,f_auto,q_auto/${r.public_id}.jpg`)).status;
  }
  check(gone !== 200, 'the file is no longer served (nothing left behind on the account)', gone);

  console.log(`\n${passed} checks passed. Nothing was left on cloud ${CLOUD}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
