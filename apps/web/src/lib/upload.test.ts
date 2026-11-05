// The upload path, driven through its real entry points with the browser's three moving parts
// faked: decoding an image, encoding a canvas, and XMLHttpRequest.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { Uploaded, UploadKind, UploadOptions } from './upload-core.ts';

// ---- fakes ---------------------------------------------------------------------------------

interface FakeBlobCall {
  type: string;
  quality: number;
}

/** Records what toBlob was asked for, so the JPEG quality can be asserted. */
const blobCalls: FakeBlobCall[] = [];
/** Canvas sizes drawn, newest last — this is what proves the aspect ratio. */
const canvases: Array<{ width: number; height: number; drew: unknown[] }> = [];
/** Set to null to make the canvas refuse to encode. */
let encodeTo: { size: number } | null = { size: 1000 };
let bitmapFor: ((file: File) => { width: number; height: number }) | null = null;
let decodeCalls = 0;

class FakeXhr {
  static live: FakeXhr[] = [];
  upload: { onprogress: ((e: unknown) => void) | null } | null = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  url = '';
  sent: FormData | null = null;
  aborted = false;

  open(_method: string, url: string) {
    this.url = url;
  }
  send(form: FormData) {
    this.sent = form;
    FakeXhr.live.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }

  // -- test drivers
  progress(loaded: number, total: number) {
    this.upload?.onprogress?.({ lengthComputable: true, loaded, total });
  }
  succeed(body: unknown, status = 200) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
  networkError() {
    this.onerror?.();
  }
  timeout() {
    this.ontimeout?.();
  }
}

const SIG = {
  uploadUrl: 'https://api.cloudinary.com/v1_1/testcloud/image/upload',
  cloudName: 'testcloud',
  apiKey: '111222333',
  params: { allowed_formats: 'jpg,jpeg,png,webp,heic', folder: 'eventseva/vendors/v1/media', timestamp: 1700000000 },
  signature: 'a'.repeat(40),
  maxBytes: 15 * 1024 * 1024,
};

const STORE_REPLY = {
  public_id: 'eventseva/vendors/v1/media/abc',
  version: 17,
  signature: 'b'.repeat(40),
  format: 'jpeg',
  bytes: 1000,
  etag: 'etag123',
  width: 2000,
  height: 1333,
};

/** A file of a given byte length, so size-dependent branches are real. */
const fileOf = (name: string, type: string, bytes: number) => new File([new Uint8Array(bytes)], name, { type });

beforeEach(() => {
  blobCalls.length = 0;
  canvases.length = 0;
  FakeXhr.live.length = 0;
  encodeTo = { size: 1000 };
  bitmapFor = () => ({ width: 3000, height: 2000 });
  decodeCalls = 0;

  (globalThis as Record<string, unknown>).createImageBitmap = async (file: File) => {
    decodeCalls++;
    if (!bitmapFor) throw new Error('cannot decode');
    const { width, height } = bitmapFor(file);
    return { width, height, close() {} };
  };
  (globalThis as Record<string, unknown>).document = {
    cookie: '',
    createElement: () => {
      const canvas = { width: 0, height: 0, drew: [] as unknown[] };
      canvases.push(canvas);
      return {
        get width() {
          return canvas.width;
        },
        set width(v: number) {
          canvas.width = v;
        },
        get height() {
          return canvas.height;
        },
        set height(v: number) {
          canvas.height = v;
        },
        getContext: () => ({ drawImage: (...args: unknown[]) => canvas.drew.push(args) }),
        toBlob: (cb: (b: Blob | null) => void, type: string, quality: number) => {
          blobCalls.push({ type, quality });
          cb(encodeTo ? new Blob([new Uint8Array(encodeTo.size)], { type: 'image/jpeg' }) : null);
        },
      };
    },
  };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).createImageBitmap;
  delete (globalThis as Record<string, unknown>).document;
});

const { MAX_SIDE, JPEG_QUALITY, UploadError, resizePhoto, prepare, postSigned } = await import('./upload-core.ts');

/** The real entry point, minus the one call that needs an API client. */
const upload = async (file: File, kind: UploadKind, opts: UploadOptions = {}): Promise<Uploaded> => {
  const ready = await prepare(file, kind);
  return postSigned(ready.file, SIG, '/papi', kind !== 'document', opts, ready.size);
};

/** Runs an upload and hands back the promise plus the XHR it created, once it has been sent. */
async function started<T>(run: () => Promise<T>) {
  const before = FakeXhr.live.length;
  const promise = run();
  // Wait for *this* upload's request, not one an earlier line left behind.
  for (let i = 0; i < 50 && FakeXhr.live.length === before; i++) await new Promise((r) => setImmediate(r));
  assert.ok(FakeXhr.live.length > before, 'no request was sent');
  return { promise, xhr: FakeXhr.live[FakeXhr.live.length - 1] };
}

const xhrOpt = { createXhr: () => new FakeXhr() as unknown as XMLHttpRequest };

// ---- 1. resizing ---------------------------------------------------------------------------

test('a camera photo is resized to the long side and keeps its shape', async () => {
  bitmapFor = () => ({ width: 3000, height: 2000 });
  const { file, size } = await resizePhoto(fileOf('DSC_0001.JPG', 'image/jpeg', 6_000_000));

  assert.equal(size?.width, MAX_SIDE);
  // 2000/3000 * 2000 = 1333.33 -> 1333. Aspect ratio held to within a pixel.
  assert.equal(size?.height, 1333);
  assert.ok(Math.abs(size!.width / size!.height - 3000 / 2000) < 0.001);
  assert.equal(canvases[0].width, 2000);
  assert.equal(canvases[0].height, 1333);
  assert.equal(file.type, 'image/jpeg');
  assert.equal(file.name, 'DSC_0001.jpg');
});

test('a portrait photo is bounded by its height', async () => {
  bitmapFor = () => ({ width: 1500, height: 4000 });
  const { size } = await resizePhoto(fileOf('tall.png', 'image/png', 900_000));
  assert.equal(size?.height, MAX_SIDE);
  assert.equal(size?.width, 750);
});

test('it is encoded as JPEG at 0.8', async () => {
  await resizePhoto(fileOf('p.jpg', 'image/jpeg', 6_000_000));
  assert.deepEqual(blobCalls, [{ type: 'image/jpeg', quality: 0.8 }]);
  assert.equal(JPEG_QUALITY, 0.8);
});

test('a photo already within the limit is left exactly as it is', async () => {
  bitmapFor = () => ({ width: 1200, height: 800 });
  const original = fileOf('small.jpg', 'image/jpeg', 100_000);
  const { file, size } = await resizePhoto(original);
  assert.equal(file, original, 'the same File object, not a re-encode');
  assert.deepEqual(size, { width: 1200, height: 800 });
  assert.equal(blobCalls.length, 0);
});

test('a format the browser cannot decode is uploaded untouched', async () => {
  bitmapFor = null; // HEIC in Chrome
  const original = fileOf('IMG_0001.HEIC', 'image/heic', 4_000_000);
  const { file, size } = await resizePhoto(original);
  assert.equal(file, original);
  assert.equal(size, null);
});

test('a canvas that will not encode leaves the original alone', async () => {
  encodeTo = null;
  const original = fileOf('p.png', 'image/png', 3_000_000);
  const { file } = await resizePhoto(original);
  assert.equal(file, original);
});

test('a re-encode that came out bigger is thrown away', async () => {
  bitmapFor = () => ({ width: 800, height: 600 });
  encodeTo = { size: 999_999 };
  const original = fileOf('tiny.png', 'image/png', 1_000);
  const { file } = await resizePhoto(original);
  assert.equal(file, original);
});

test('a PDF is not an image and is never touched', async () => {
  const original = fileOf('aadhaar.pdf', 'application/pdf', 200_000);
  const { file, size } = await resizePhoto(original);
  assert.equal(file, original);
  assert.equal(size, null);
  assert.equal(decodeCalls, 0);
});

test('documents and videos are not resized, only gallery photos are', async () => {
  for (const kind of ['document', 'video'] as const) {
    decodeCalls = 0;
    blobCalls.length = 0;
    const { promise, xhr } = await started(() => upload(fileOf('f.jpg', 'image/jpeg', 5_000_000), kind, xhrOpt));
    xhr.succeed(STORE_REPLY);
    await promise;
    assert.equal(blobCalls.length, 0, `${kind} was re-encoded`);
  }
});

// ---- 2. progress ---------------------------------------------------------------------------

test('progress is reported as a fraction of the bytes actually sent', async () => {
  const seen: number[] = [];
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 5_000_000), 'photo', { ...xhrOpt, onProgress: (f) => seen.push(f) }));
  xhr.progress(0, 1000);
  xhr.progress(450, 1000);
  xhr.progress(1000, 1000);
  xhr.succeed(STORE_REPLY);
  await promise;
  assert.deepEqual(seen, [0, 0.45, 1]);
});

test('a length that cannot be computed reports nothing rather than a wrong number', async () => {
  const seen: number[] = [];
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 100), 'photo', { ...xhrOpt, onProgress: (f) => seen.push(f) }));
  xhr.upload?.onprogress?.({ lengthComputable: false, loaded: 10, total: 0 });
  xhr.succeed(STORE_REPLY);
  await promise;
  assert.deepEqual(seen, []);
});

// ---- 3. cancelling -------------------------------------------------------------------------

test('cancelling aborts the request and reads as cancelled, not failed', async () => {
  const controller = new AbortController();
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 5_000_000), 'photo', { ...xhrOpt, signal: controller.signal }));
  controller.abort();
  const err = await promise.then(() => null, (e) => e);
  assert.ok(err instanceof UploadError);
  assert.equal(err.code, 'CANCELLED');
  assert.notEqual(err.code, 'UPLOAD_FAILED');
  assert.equal((xhr as unknown as FakeXhr).aborted, true);
});

test('a signal already aborted never opens a request at all', async () => {
  const controller = new AbortController();
  controller.abort();
  const err = await upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', { ...xhrOpt, signal: controller.signal }).then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'CANCELLED');
  assert.equal(FakeXhr.live.length, 0);
});

test('finishing an upload stops it listening to its signal', async () => {
  const controller = new AbortController();
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', { ...xhrOpt, signal: controller.signal }));
  xhr.succeed(STORE_REPLY);
  await promise;
  // Cancelling a finished upload must not reach back into it.
  controller.abort();
  assert.equal((xhr as unknown as FakeXhr).aborted, false);
  assert.equal(xhr.onload, null, 'handlers were cleaned up');
});

// ---- 4. failures ---------------------------------------------------------------------------

test('an HTTP error from the store is an upload failure', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  xhr.respond(500, { error: { message: 'nope' } });
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('a 200 carrying an error body is still a failure', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  xhr.respond(200, { error: { message: 'bad signature' } });
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('a dropped connection is an upload failure', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  xhr.networkError();
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('a timeout is an upload failure', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  xhr.timeout();
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('a file over the signed ceiling is refused before anything is sent', async () => {
  bitmapFor = () => ({ width: 1200, height: 800 });
  const err = await upload(fileOf('huge.jpg', 'image/jpeg', SIG.maxBytes + 1), 'photo', xhrOpt).then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'FILE_TOO_BIG');
  assert.equal(FakeXhr.live.length, 0);
});

// ---- 5. several at once --------------------------------------------------------------------

test('two uploads keep their own progress, and cancelling one leaves the other alone', async () => {
  const a: number[] = [];
  const b: number[] = [];
  const stopA = new AbortController();

  const pa = upload(fileOf('a.jpg', 'image/jpeg', 1000), 'photo', { ...xhrOpt, onProgress: (f) => a.push(f), signal: stopA.signal });
  const pb = upload(fileOf('b.jpg', 'image/jpeg', 1000), 'photo', { ...xhrOpt, onProgress: (f) => b.push(f) });
  for (let i = 0; i < 40 && FakeXhr.live.length < 2; i++) await new Promise((r) => setImmediate(r));
  assert.equal(FakeXhr.live.length, 2);
  const [xa, xb] = FakeXhr.live;

  xa.progress(100, 1000);
  xb.progress(900, 1000);
  stopA.abort();
  xb.succeed(STORE_REPLY);

  const ra = await pa.then(() => null, (e) => e);
  const rb = await pb;
  assert.equal((ra as InstanceType<typeof UploadError>).code, 'CANCELLED');
  assert.equal(rb.publicId, STORE_REPLY.public_id);
  assert.deepEqual(a, [0.1]);
  assert.deepEqual(b, [0.9]);
  assert.equal(xb.aborted, false);
});

// ---- 6. the signed-upload contract ---------------------------------------------------------

test('the signed parameters go up exactly as they came down', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  const form = (xhr as unknown as FakeXhr).sent!;
  assert.equal(form.get('api_key'), SIG.apiKey);
  assert.equal(form.get('signature'), SIG.signature);
  for (const [k, v] of Object.entries(SIG.params)) assert.equal(form.get(k), String(v), `param ${k}`);
  assert.ok(form.get('file'), 'the file itself is attached');
  // Nothing of ours is smuggled in beside them.
  assert.deepEqual(new Set([...form.keys()]), new Set(['file', 'api_key', 'signature', ...Object.keys(SIG.params)]));
  assert.equal(xhr.url, SIG.uploadUrl);
  xhr.succeed(STORE_REPLY);
  await promise;
});

test("the store's reply is passed through, with jpeg spelled the way the API wants", async () => {
  const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  xhr.succeed(STORE_REPLY);
  const up = await promise;
  assert.deepEqual(up, {
    publicId: STORE_REPLY.public_id,
    version: 17,
    signature: STORE_REPLY.signature,
    format: 'jpg',
    bytes: 1000,
    etag: 'etag123',
    width: 2000,
    height: 1333,
  });
});

test('a gallery photo with no dimensions anywhere is refused rather than invented', async () => {
  bitmapFor = null;
  const { promise, xhr } = await started(() => upload(fileOf('x.heic', 'image/heic', 1000), 'photo', xhrOpt));
  xhr.succeed({ ...STORE_REPLY, width: undefined, height: undefined });
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'SIZE_UNKNOWN');
});

test('a document needs no dimensions', async () => {
  const { promise, xhr } = await started(() => upload(fileOf('pan.pdf', 'application/pdf', 1000), 'document', xhrOpt));
  xhr.succeed({ ...STORE_REPLY, width: undefined, height: undefined, format: 'pdf' });
  const up = await promise;
  assert.equal(up.format, 'pdf');
});

// ---- 7. the awkward files ------------------------------------------------------------------

test('a 0 KB file is refused before anything is sent', async () => {
  bitmapFor = () => ({ width: 0, height: 0 });
  const empty = new File([], 'empty.jpg', { type: 'image/jpeg' });
  // Nothing to decode, nothing to shrink: it survives prepare untouched…
  const { file } = await resizePhoto(empty);
  assert.equal(file, empty);
  // …and the store is never asked to take it.
  const err = await upload(empty, 'photo', xhrOpt).then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'EMPTY_FILE');
  assert.equal(FakeXhr.live.length, 0);
});

test('a corrupted image is uploaded as it is rather than refused by us', async () => {
  // The bytes are there, the browser just cannot decode them. The store is the judge of that.
  bitmapFor = null;
  const broken = fileOf('half-written.jpg', 'image/jpeg', 120_000);
  const { file, size } = await resizePhoto(broken);
  assert.equal(file, broken);
  assert.equal(size, null);
});

test('a PDF renamed as a JPG is not re-encoded, and the store decides', async () => {
  // The name and the type both lie; decoding is what finds out.
  bitmapFor = null;
  const fake = fileOf('invoice.jpg', 'image/jpeg', 90_000);
  const { file } = await resizePhoto(fake);
  assert.equal(file, fake, 'left alone for the store to reject');
  const { promise, xhr } = await started(() => upload(fake, 'photo', xhrOpt));
  xhr.respond(400, { error: { message: 'Invalid image file' } });
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('an unsupported type is never treated as an image', async () => {
  for (const [name, type] of [['notes.txt', 'text/plain'], ['clip.avi', 'video/x-msvideo'], ['app.exe', 'application/octet-stream']]) {
    decodeCalls = 0;
    const { file, size } = await resizePhoto(fileOf(name, type, 5000));
    assert.equal(size, null, name);
    assert.equal(decodeCalls, 0, `${name} should not be decoded`);
    assert.equal(file.type, type);
  }
});

test('a portrait photo stays portrait once the browser has applied its rotation', async () => {
  // createImageBitmap honours EXIF orientation, so a sideways-stored portrait arrives upright and
  // the long side to bound is its height.
  bitmapFor = () => ({ width: 3000, height: 4000 });
  const { size } = await resizePhoto(fileOf('IMG_2201.jpg', 'image/jpeg', 7_000_000));
  assert.equal(size?.height, MAX_SIDE);
  assert.equal(size?.width, 1500);
  assert.ok(size!.height > size!.width, 'still taller than it is wide');
});

// ---- 8. what the store says ------------------------------------------------------------------

test("an expired signature and the store's other refusals all read as one failure", async () => {
  // 401 expired/invalid signature, 403 forbidden, 413 too large for the account, 500 their fault.
  for (const status of [401, 403, 413, 500]) {
    const { promise, xhr } = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
    xhr.respond(status, { error: { message: 'something the store said' } });
    const err = await promise.then(() => null, (e) => e);
    assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED', `status ${status}`);
    // Never the store's own words, and never the number.
    assert.ok(!String((err as Error).message).includes('something the store said'));
    assert.ok(!String((err as Error).message).includes(String(status)));
  }
});

// ---- 9. things going wrong part-way ----------------------------------------------------------

test('the connection dropping half way through is a failure, not a silent stop', async () => {
  const seen: number[] = [];
  const { promise, xhr } = await started(() => upload(fileOf('big.jpg', 'image/jpeg', 4_000_000), 'photo', { ...xhrOpt, onProgress: (f) => seen.push(f) }));
  xhr.progress(2_000_000, 4_000_000);
  xhr.networkError();
  const err = await promise.then(() => null, (e) => e);
  assert.equal((err as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
  assert.deepEqual(seen, [0.5], 'it had reported real progress first');
});

test('cancelling and then trying again starts a clean upload', async () => {
  const stop = new AbortController();
  const first = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', { ...xhrOpt, signal: stop.signal }));
  stop.abort();
  assert.equal(((await first.promise.then(() => null, (e) => e)) as InstanceType<typeof UploadError>).code, 'CANCELLED');

  // A new attempt gets its own request and is unaffected by the cancelled one.
  const second = await started(() => upload(fileOf('p.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  assert.notEqual(second.xhr, first.xhr);
  second.xhr.succeed(STORE_REPLY);
  assert.equal((await second.promise).publicId, STORE_REPLY.public_id);
  assert.equal((first.xhr as unknown as FakeXhr).aborted, true);
});

test('the same picture chosen twice uploads twice, independently', async () => {
  // Deliberate: the server decides whether it is a duplicate (MEDIA_DUPLICATE on the etag), and
  // two separate choices must not silently collapse into one here.
  const a = await started(() => upload(fileOf('same.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  const b = await started(() => upload(fileOf('same.jpg', 'image/jpeg', 1000), 'photo', xhrOpt));
  assert.notEqual(a.xhr, b.xhr);
  a.xhr.succeed(STORE_REPLY);
  b.xhr.respond(409, { error: { message: 'already have it' } });
  assert.equal((await a.promise).publicId, STORE_REPLY.public_id);
  assert.equal(((await b.promise.then(() => null, (e) => e)) as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
});

test('one of two uploads failing leaves the other alone', async () => {
  const pa = upload(fileOf('a.jpg', 'image/jpeg', 1000), 'photo', xhrOpt);
  const pb = upload(fileOf('b.jpg', 'image/jpeg', 1000), 'photo', xhrOpt);
  for (let i = 0; i < 40 && FakeXhr.live.length < 2; i++) await new Promise((r) => setImmediate(r));
  const [xa, xb] = FakeXhr.live;
  xa.networkError();
  xb.succeed(STORE_REPLY);
  assert.equal(((await pa.then(() => null, (e) => e)) as InstanceType<typeof UploadError>).code, 'UPLOAD_FAILED');
  assert.equal((await pb).publicId, STORE_REPLY.public_id, 'the second one still finished');
});
