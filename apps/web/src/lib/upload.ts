// Uploading a file: a customer's licence or an answer to a vendor's question, a vendor's photos
// and KYC documents. The API signs where the file may go and for how long; the browser then posts
// it straight to the store, and the API checks the store's signed reply when the row is saved. So
// the file never passes through our server, and nothing but a signed upload is accepted.
//
// This file does only the asking: the shrinking, the sending and the cancelling live in
// upload-core.ts, which imports no API client and is therefore testable on its own.
import type { UploadSignature } from '@eventseva/app-shared';
import { api } from './api';
import { partnerApi } from './partner-api';
import { type UploadKind, type UploadOptions, UploadError, postSigned, prepare } from './upload-core';

export { MAX_SIDE, JPEG_QUALITY, UploadError, resizePhoto } from './upload-core';
export type { Uploaded, UploadErrorCode, UploadKind, UploadOptions } from './upload-core';

/** A photo or PDF answering a vendor's question. Private: only the customer and that vendor can open it. */
export const uploadAnswerFile = (file: File, opts: UploadOptions = {}) =>
  api.post<UploadSignature>('/v1/me/answer-upload').then((sig) => postSigned(file, sig, '/api', false, opts));

/** The driving licence a self-drive car needs. */
export const uploadLicencePhoto = (file: File, opts: UploadOptions = {}) =>
  api.post<UploadSignature>('/v1/me/licence/upload').then((sig) => postSigned(file, sig, '/api', false, opts));

/** A vendor's gallery photo, video, or KYC document. */
export async function uploadForVendor(file: File, kind: UploadKind, opts: UploadOptions = {}) {
  const ready = await prepare(file, kind);
  // Shrinking a large photo takes a moment; a cancel during it must not then start an upload.
  if (opts.signal?.aborted) throw new UploadError('CANCELLED');
  const sig = await partnerApi.post<UploadSignature>('/v1/partner/uploads/sign', { kind });
  return postSigned(ready.file, sig, '/papi', kind !== 'document', opts, ready.size);
}
