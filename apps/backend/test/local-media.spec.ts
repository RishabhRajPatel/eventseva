// Local file storage, used instead of Cloudinary while developing. What matters here is that it
// only accepts what this server signed, and that nothing can write or read outside its own folder.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signParams } from '../src/media/cloudinary.service';
import { LocalMediaService, LOCAL_CLOUD } from '../src/media/local-media.service';
import type { AppConfig } from '../src/config';

const JWT = 'a-long-development-secret-value-for-tests';

async function service() {
  const mediaDir = await mkdtemp(join(tmpdir(), 'eventseva-media-'));
  const config = { jwtSecret: JWT, mediaDir, mediaStorage: 'local' } as AppConfig;
  return { local: new LocalMediaService(config), mediaDir };
}

const png = Buffer.from('89504e470d0a1a0a', 'hex');

/** What the app posts back: the signed params, plus the file. */
const fieldsFrom = (sig: { apiKey: string; signature: string; params: Record<string, string | number> }) => ({
  api_key: sig.apiKey,
  signature: sig.signature,
  ...Object.fromEntries(Object.entries(sig.params).map(([k, v]) => [k, String(v)])),
});

describe('local media storage', () => {
  it('signs an upload into the vendor’s own folder, pointed at this API', async () => {
    const { local } = await service();
    const sig = local.signUpload('v1', 'photo');
    expect(sig.uploadUrl).toBe('/v1/uploads/local');
    expect(sig.cloudName).toBe(LOCAL_CLOUD);
    expect(sig.params.folder).toBe('eventseva/vendors/v1/media');
    expect(sig.maxBytes).toBeGreaterThan(0);
  });

  it('takes a file it signed, and answers the way Cloudinary does', async () => {
    const { local, mediaDir } = await service();
    const sig = local.signUpload('v1', 'photo');
    const out = await local.accept(fieldsFrom(sig), { buffer: png, originalname: 'photo.png' });

    expect(out.public_id.startsWith('eventseva/vendors/v1/media/')).toBe(true);
    expect(out.format).toBe('png');
    expect(out.bytes).toBe(png.length);
    // The etag is the file's MD5, which is what the media row uses to spot the same photo twice.
    expect(out.etag).toHaveLength(32);
    // And the response signature is what the register call checks.
    expect(local.verifyUploadResponse(out.public_id, out.version, out.signature)).toBe(true);

    const onDisk = await readFile(join(mediaDir, `${out.public_id}.png`));
    expect(onDisk.equals(png)).toBe(true);
  });

  it('refuses an upload this server did not sign', async () => {
    const { local } = await service();
    const sig = local.signUpload('v1', 'photo');
    const forged = { ...fieldsFrom(sig), signature: 'deadbeef' };
    await expect(local.accept(forged, { buffer: png, originalname: 'photo.png' })).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });

    // Changing where the file lands after signing breaks the signature too.
    const moved = { ...fieldsFrom(sig), folder: 'eventseva/vendors/someone-else/media' };
    await expect(local.accept(moved, { buffer: png, originalname: 'photo.png' })).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });
  });

  it('only takes the formats the signature allows', async () => {
    const { local } = await service();
    const photo = local.signUpload('v1', 'photo');
    await expect(local.accept(fieldsFrom(photo), { buffer: png, originalname: 'movie.mp4' })).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });
    await expect(local.accept(fieldsFrom(photo), { buffer: png, originalname: 'noextension' })).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });
    // A video signature takes the video formats, and not an image.
    const video = local.signUpload('v1', 'video');
    await expect(local.accept(fieldsFrom(video), { buffer: png, originalname: 'clip.mp4' })).resolves.toMatchObject({ format: 'mp4' });
  });

  it('cannot be talked into writing or reading outside its own folder', async () => {
    const { local, mediaDir } = await service();
    // A secret sitting next to the media folder, the way a real one might.
    await writeFile(join(mediaDir, '..', 'outside.txt'), 'secret');

    // Climbing out is refused outright.
    expect(() => local.pathFor('../outside.txt')).toThrow(/Bad file path/);
    expect(() => local.pathFor('a/../../outside.txt')).toThrow(/Bad file path/);
    // An id that looks absolute is pinned inside the folder instead, so it can only ever name a
    // file that does not exist — never /etc/passwd itself.
    expect(local.pathFor('/etc/passwd').startsWith(mediaDir)).toBe(true);
    expect(local.pathFor('/etc/passwd')).not.toBe('/etc/passwd');

    // And a folder with .. in it is refused before anything is written.
    const sig = local.signUpload('v1', 'photo');
    const params = { ...fieldsFrom(sig), folder: 'eventseva/../../..' };
    // Re-signed properly, so it is the folder check that refuses this and not the signature.
    params.signature = signParams(
      Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'signature' && k !== 'api_key')),
      createHash('sha256').update(`local-media:${JWT}`).digest('hex'),
    );
    await expect(local.accept(params, { buffer: png, originalname: 'x.png' })).rejects.toMatchObject({ code: 'UPLOAD_INVALID' });
  });

  it('gives private documents a link that stops working', async () => {
    const { local } = await service();
    const url = local.privateDownloadUrl('eventseva/customers/c1/licence/abc', 'jpg', 600);
    const q = new URLSearchParams(url.split('?')[1]);
    const args = [q.get('public_id')!, q.get('format')!, Number(q.get('expires_at')), q.get('signature')!] as const;

    expect(() => local.checkPrivateLink(...args)).not.toThrow();
    // Someone else's document, with this link's signature.
    expect(() => local.checkPrivateLink('eventseva/customers/c2/licence/abc', args[1], args[2], args[3])).toThrow(/not valid/);
    // The same link, after its window.
    expect(() => local.checkPrivateLink(args[0], args[1], Math.floor(Date.now() / 1000) - 1, args[3])).toThrow(/expired/);
  });

  it('removes the file when the row goes, and does not mind if it is already gone', async () => {
    const { local, mediaDir } = await service();
    const sig = local.signUpload('v1', 'photo');
    const out = await local.accept(fieldsFrom(sig), { buffer: png, originalname: 'photo.png' });

    await local.destroy(out.public_id);
    await expect(stat(join(mediaDir, `${out.public_id}.png`))).rejects.toThrow();
    await expect(local.destroy(out.public_id)).resolves.toBeUndefined();
  });

  it('a photo sent as evidence must be the vendor’s own upload', async () => {
    const { local } = await service();
    const sig = local.signUpload('v1', 'photo');
    const mine = await local.accept(fieldsFrom(sig), { buffer: png, originalname: 'a.png' });

    expect(local.evidencePhotoIds('v1', [{ publicId: mine.public_id, version: mine.version, signature: mine.signature }])).toEqual([mine.public_id]);
    // Another vendor's folder, even with a signature of our own.
    expect(() => local.evidencePhotoIds('v2', [{ publicId: mine.public_id, version: mine.version, signature: mine.signature }])).toThrow();
  });
});
