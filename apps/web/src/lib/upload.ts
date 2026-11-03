// Uploading a file: a customer's licence or an answer to a vendor's question, a vendor's photos
// and KYC documents. The API signs where the file may go and for how long; the browser then posts
// it straight to the store, and the API checks the store's signed reply when the row is saved. So
// the file never passes through our server, and nothing but a signed upload is accepted.
import type { CloudinaryUploadResult, UploadSignature } from '@eventseva/app-shared';
import { api } from './api';
import { partnerApi } from './partner-api';

export class UploadError extends Error {
  constructor(readonly code: 'FILE_TOO_BIG' | 'UPLOAD_FAILED' | 'SIZE_UNKNOWN') {
    super(code);
  }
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

/**
 * An image's size, read from the file itself — best effort.
 *
 * Cloudinary reports the dimensions of what it stored, so in production this is only a fallback.
 * It matters for the local development store, which reports none. It can genuinely fail: Chrome
 * cannot decode HEIC, which is a format the API accepts and the one an iPhone produces. A failure
 * here is therefore not a reason to refuse the upload — only a reason to fall back to the store.
 */
async function measure(file: File): Promise<{ width: number; height: number } | null> {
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

/**
 * `needsSize` is only true for a gallery photo or video: `POST /v1/partner/media` requires the
 * dimensions. A KYC document, a licence or a file answering a question is saved by public id alone,
 * and a PDF has no pixel size to give.
 */
async function post(file: File, sig: UploadSignature, proxy: '/api' | '/papi', needsSize = false): Promise<Uploaded> {
  if (file.size > sig.maxBytes) throw new UploadError('FILE_TOO_BIG');
  const size = await measure(file);

  const form = new FormData();
  // The signed params must go up exactly as they came down: changing any of them breaks the
  // signature, which is what stops a file being written into someone else's folder.
  form.append('file', file);
  form.append('api_key', sig.apiKey);
  form.append('signature', sig.signature);
  for (const [k, v] of Object.entries(sig.params)) form.append(k, String(v));

  let res: Response;
  try {
    res = await fetch(target(sig.uploadUrl, proxy), { method: 'POST', body: form });
  } catch {
    throw new UploadError('UPLOAD_FAILED');
  }
  const json = (await res.json().catch(() => null)) as (CloudinaryUploadResult & { error?: unknown }) | null;
  if (!res.ok || !json || json.error) throw new UploadError('UPLOAD_FAILED');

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

/** A photo or PDF answering a vendor's question. Private: only the customer and that vendor can open it. */
export const uploadAnswerFile = (file: File) =>
  api.post<UploadSignature>('/v1/me/answer-upload').then((sig) => post(file, sig, '/api'));

/** The driving licence a self-drive car needs. */
export const uploadLicencePhoto = (file: File) =>
  api.post<UploadSignature>('/v1/me/licence/upload').then((sig) => post(file, sig, '/api'));

/** A vendor's gallery photo, video, or KYC document. */
export const uploadForVendor = (file: File, kind: 'photo' | 'video' | 'document') =>
  partnerApi.post<UploadSignature>('/v1/partner/uploads/sign', { kind }).then((sig) => post(file, sig, '/papi', kind !== 'document'));
