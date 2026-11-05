// What an upload does once the API has signed it: shrink the photo, send it with progress, and
// let it be cancelled. Kept free of the API clients so it can be tested on its own, the same way
// proxy-rules.ts sits beside proxy.ts — `upload.ts` is the thin layer that asks for a signature.
//
// Before sending, a gallery photo is resized to at most 2000 px and re-encoded as JPEG 0.8, and the
// send itself goes through XMLHttpRequest rather than fetch — both are docs/UX.md §6, and both for
// the same reason: a vendor on mobile broadband uploading a camera original needs it to be 5–10×
// smaller and needs to see it moving. `fetch` cannot report upload progress and cannot be shown as
// a percentage, so it is not used for the file itself. The apps do exactly this
// (apps/partner/src/lib/upload.ts); this is the website doing the same.
import type { CloudinaryUploadResult, UploadSignature } from '@eventseva/app-shared';

export type UploadErrorCode = 'FILE_TOO_BIG' | 'EMPTY_FILE' | 'UPLOAD_FAILED' | 'SIZE_UNKNOWN' | 'CANCELLED';

export class UploadError extends Error {
  // Declared rather than a constructor parameter property: the tests run under Node's
  // strip-only TypeScript, which cannot compile the shorthand.
  readonly code: UploadErrorCode;
  constructor(code: UploadErrorCode) {
    super(code);
    this.name = 'UploadError';
    this.code = code;
  }
}

/** docs/UX.md §6, and the same constants the Partner app uses. */
export const MAX_SIDE = 2000;
export const JPEG_QUALITY = 0.8;

export interface UploadOptions {
  /** 0…1 while the file goes to the store. The UI shows it as a percentage. */
  onProgress?: (fraction: number) => void;
  /** Aborting it cancels this one upload (`xhr.abort()`), and nothing else. */
  signal?: AbortSignal;
  /** Seams for tests; the browser's own are used when these are absent. */
  createXhr?: () => XMLHttpRequest;
}

/** What a saved row needs back: enough for the API to verify the upload was ours. */
export interface Uploaded {
  publicId: string;
  version: number;
  signature: string;
  format: string;
  bytes: number;
  etag: string;
  /** Measured here: the local development store does not report them, and the API requires them. */
  width: number;
  height: number;
}

/**
 * Cloudinary gives an absolute URL. The local store used in development gives a path on our own
 * API, which from the browser means going through the proxy for whoever is uploading.
 */
const target = (uploadUrl: string, proxy: '/api' | '/papi') => (uploadUrl.startsWith('/') ? `${proxy}${uploadUrl}` : uploadUrl);

const cancelled = () => new UploadError('CANCELLED');

type Size = { width: number; height: number };

/**
 * An image's size, read from the file itself — best effort.
 *
 * Cloudinary reports the dimensions of what it stored, so in production this is only a fallback.
 * It matters for the local development store, which reports none. It can genuinely fail: Chrome
 * cannot decode HEIC, which is a format the API accepts and the one an iPhone produces. A failure
 * here is therefore not a reason to refuse the upload — only a reason to fall back to the store.
 */
async function measure(file: File): Promise<Size | null> {
  if (!file.type.startsWith('image/')) return null;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

const jpgName = (name: string) => `${name.replace(/\.[^.]+$/, '')}.jpg`;

/** `toBlob` is callback-based and may hand back null when the format cannot be encoded. */
function toJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', JPEG_QUALITY);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Resizes a photo so its long side is at most 2000 px (never upscaled) and re-encodes it as
 * JPEG 0.8 — 5–10× smaller than a camera original (docs/UX.md §6).
 *
 * Every failure returns the original file rather than throwing: a photo that cannot be shrunk is
 * still a photo the vendor wants uploaded, and the server enforces the real limits anyway. That
 * covers a format the browser cannot decode (HEIC in Chrome, which iPhones produce), a canvas that
 * will not encode, and a "smaller" result that came out bigger than what we started with.
 */
export async function resizePhoto(file: File): Promise<{ file: File; size: Size | null }> {
  if (!file.type.startsWith('image/')) return { file, size: null };
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!width || !height) return { file, size: null };
    const long = Math.max(width, height);
    // Already small enough and already a JPEG: re-encoding would only lose quality.
    if (long <= MAX_SIDE && file.type === 'image/jpeg') return { file, size: { width, height } };

    const scale = long > MAX_SIDE ? MAX_SIDE / long : 1;
    // Aspect ratio is kept by scaling both sides by the same factor; round to whole pixels and
    // never to zero.
    const out = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };

    if (typeof document === 'undefined') return { file, size: { width, height } };
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { file, size: { width, height } };
    ctx.drawImage(bitmap, 0, 0, out.width, out.height);

    const blob = await toJpeg(canvas);
    if (!blob || !blob.size) return { file, size: { width, height } };
    // A tiny PNG can re-encode larger than it started. Keep whichever is smaller.
    if (blob.size >= file.size && scale === 1) return { file, size: { width, height } };

    return { file: new File([blob], jpgName(file.name), { type: 'image/jpeg', lastModified: file.lastModified }), size: out };
  } catch {
    return { file, size: null };
  } finally {
    bitmap?.close();
  }
}

/**
 * One multipart POST with upload progress. XMLHttpRequest, not fetch — fetch cannot report how much
 * of the body has gone out, which is what §6 asks to be shown, and cannot be aborted per file in
 * the same breath.
 */
function postWithProgress(url: string, form: FormData, opts: UploadOptions): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(cancelled());
      return;
    }
    const xhr = opts.createXhr ? opts.createXhr() : new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    // Every path out of here goes through `done`, so no listener outlives its upload — several
    // files upload at once and each must leave nothing behind when it finishes, fails or is cancelled.
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener?.('abort', onAbort);
      if (xhr.upload) xhr.upload.onprogress = null;
      xhr.onload = xhr.onerror = xhr.ontimeout = xhr.onabort = null;
      fn();
    };
    opts.signal?.addEventListener?.('abort', onAbort);
    xhr.open('POST', url);
    if (xhr.upload) {
      xhr.upload.onprogress = (e: ProgressEvent) => {
        if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total));
      };
    }
    xhr.onload = () => done(() => resolve({ status: xhr.status, body: xhr.responseText }));
    xhr.onerror = () => done(() => reject(new UploadError('UPLOAD_FAILED')));
    xhr.ontimeout = () => done(() => reject(new UploadError('UPLOAD_FAILED')));
    xhr.onabort = () => done(() => reject(cancelled()));
    xhr.send(form);
  });
}

/**
 * `needsSize` is only true for a gallery photo or video: `POST /v1/partner/media` requires the
 * dimensions. A KYC document, a licence or a file answering a question is saved by public id alone,
 * and a PDF has no pixel size to give.
 */
export async function postSigned(file: File, sig: UploadSignature, proxy: '/api' | '/papi', needsSize = false, opts: UploadOptions = {}, known: Size | null = null): Promise<Uploaded> {
  if (file.size > sig.maxBytes) throw new UploadError('FILE_TOO_BIG');
  // A picker can hand back a zero-byte file — a cancelled camera, a file still syncing from cloud
  // storage, a dead symlink. Sending it wastes a round trip and registers a row with no picture.
  if (file.size === 0) throw new UploadError('EMPTY_FILE');
  const size = known ?? (await measure(file));

  const form = new FormData();
  // The signed params must go up exactly as they came down: changing any of them breaks the
  // signature, which is what stops a file being written into someone else's folder.
  form.append('file', file);
  form.append('api_key', sig.apiKey);
  form.append('signature', sig.signature);
  for (const [k, v] of Object.entries(sig.params)) form.append(k, String(v));

  const { status, body } = await postWithProgress(target(sig.uploadUrl, proxy), form, opts);
  let json: (CloudinaryUploadResult & { error?: unknown }) | null = null;
  try {
    json = body ? (JSON.parse(body) as CloudinaryUploadResult & { error?: unknown }) : null;
  } catch {
    json = null;
  }
  if (status < 200 || status >= 300 || !json || json.error) throw new UploadError('UPLOAD_FAILED');

  // The store's own numbers first, ours second. With neither — a format this browser cannot read,
  // on a store that does not measure — say so, rather than registering a made-up shape.
  const width = json.width ?? size?.width ?? 0;
  const height = json.height ?? size?.height ?? 0;
  if (needsSize && (!width || !height)) throw new UploadError('SIZE_UNKNOWN');

  return {
    publicId: json.public_id,
    version: json.version,
    signature: json.signature,
    // Cloudinary says 'jpeg' where the API expects 'jpg'.
    format: json.format === 'jpeg' ? 'jpg' : json.format,
    bytes: json.bytes ?? file.size,
    etag: json.etag,
    width,
    height,
  };
}

export type UploadKind = 'photo' | 'video' | 'document';

/**
 * Only a gallery photo is resized. A document may be a photo of an Aadhaar card, where re-encoding
 * is the wrong thing to do — the small print has to survive — and a PDF has nothing to resize; a
 * video is left to the server's own limits (docs/UX.md §6 resizes photos, not video).
 */
export async function prepare(file: File, kind: UploadKind): Promise<{ file: File; size: Size | null }> {
  return kind === 'photo' ? resizePhoto(file) : { file, size: null };
}
