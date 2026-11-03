import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppError } from '../common/errors';
import type { AppConfig } from '../config';
import { CloudinaryService, signParams, UPLOAD_RULES, type UploadKind } from './cloudinary.service';

/**
 * Where a local public id says it belongs. The apps send Cloudinary's own field names, so the
 * stored id keeps Cloudinary's shape (`folder/name`) and nothing downstream has to care which
 * storage it came from.
 */
export const LOCAL_CLOUD = 'local';

/** Files are written under this, one directory per folder in the public id. */
export const DEFAULT_MEDIA_DIR = 'media-uploads';

/**
 * Development storage: uploads go to this API and are written to disk, instead of going to
 * Cloudinary. Everything else — the signature the app must send, the response it gets back, the
 * verification afterwards — keeps Cloudinary's shape, so the apps upload exactly the same way and
 * only the URL they are handed differs.
 *
 * Refused in production (see loadConfig): real customers' photos are not served off a container's
 * local disk, which is lost the moment it restarts.
 */
@Injectable()
export class LocalMediaService extends CloudinaryService {
  private readonly log = new Logger('LocalMedia');

  constructor(private readonly appConfig: AppConfig) {
    super(appConfig);
  }

  /** Signs uploads and private links. Derived from JWT_SECRET so there is no extra secret to set. */
  private get secret() {
    return createHash('sha256').update(`local-media:${this.appConfig.jwtSecret}`).digest('hex');
  }

  private get root() {
    return this.appConfig.mediaDir ?? DEFAULT_MEDIA_DIR;
  }

  /** The apps build URLs from this; `local` tells them to ask this API rather than Cloudinary. */
  override get cloudName() {
    return LOCAL_CLOUD;
  }

  /**
   * A public id maps to a path under the media root. Checked rather than trusted: a `..` or an
   * absolute path in an id must never reach outside the root.
   */
  pathFor(publicId: string): string {
    const clean = normalize(publicId).replace(/^([/\\])+/, '');
    const full = join(this.root, clean);
    if (!full.startsWith(normalize(this.root) + sep)) {
      throw new AppError('UPLOAD_INVALID', 'Bad file path.', HttpStatus.BAD_REQUEST);
    }
    return full;
  }

  protected override signInto(folder: string, kind: UploadKind) {
    const rule = UPLOAD_RULES[kind];
    const params: Record<string, string | number> = {
      allowed_formats: rule.formats,
      folder,
      timestamp: Math.floor(Date.now() / 1000),
      ...(kind === 'document' ? { type: 'private' } : {}),
    };
    return {
      // Relative on purpose: the app already knows this API's base, and hard-coding a host here
      // would break the moment the phone talks to a LAN address instead of localhost.
      uploadUrl: '/v1/uploads/local',
      cloudName: LOCAL_CLOUD,
      apiKey: LOCAL_CLOUD,
      params,
      signature: signParams(params, this.secret),
      maxBytes: rule.maxBytes,
    };
  }

  /** Checks what the app sent back against what this service signed when it took the file. */
  override verifyUploadResponse(publicId: string, version: number | string, signature: string): boolean {
    return signParams({ public_id: publicId, version }, this.secret) === String(signature ?? '').toLowerCase();
  }

  /** Private documents: a link that stops working, so an admin's copied URL does not live forever. */
  override privateDownloadUrl(publicId: string, format: string, ttlSec = 600): string {
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSec;
    const params = { public_id: publicId, format, expires_at: expiresAt };
    const query = new URLSearchParams({
      public_id: publicId,
      format,
      expires_at: String(expiresAt),
      signature: signParams(params, this.secret),
    });
    return `/v1/uploads/private?${query.toString()}`;
  }

  /** Whether a private link is this service's own and still inside its window. */
  checkPrivateLink(publicId: string, format: string, expiresAt: number, signature: string): void {
    if (!Number.isFinite(expiresAt) || expiresAt * 1000 < Date.now()) {
      throw new AppError('LINK_EXPIRED', 'This link has expired. Open the document again.', HttpStatus.GONE);
    }
    if (signParams({ public_id: publicId, format, expires_at: expiresAt }, this.secret) !== signature) {
      throw new AppError('UPLOAD_INVALID', 'This link is not valid.', HttpStatus.FORBIDDEN);
    }
  }

  /**
   * Takes one upload. The signature proves this API handed it out, so a stranger cannot write
   * files here, and the folder in the signed params is where it goes — not anything the caller
   * adds on top.
   */
  async accept(fields: Record<string, string>, file: { buffer: Buffer; originalname: string }) {
    const { signature, api_key: apiKey, ...params } = fields;
    if (apiKey !== LOCAL_CLOUD) throw new AppError('UPLOAD_INVALID', 'Unknown upload key.', HttpStatus.FORBIDDEN);
    if (signParams(params, this.secret) !== signature) {
      throw new AppError('UPLOAD_INVALID', 'This upload was not signed by this server.', HttpStatus.FORBIDDEN);
    }
    const folder = params.folder;
    if (!folder || folder.includes('..')) throw new AppError('UPLOAD_INVALID', 'Bad folder.', HttpStatus.BAD_REQUEST);

    const ext = (file.originalname.split('.').pop() ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const allowed = String(params.allowed_formats ?? '').split(',');
    if (!ext || !allowed.includes(ext)) {
      throw new AppError('UPLOAD_INVALID', `This file type is not allowed here (${allowed.join(', ')}).`, HttpStatus.BAD_REQUEST);
    }

    // Cloudinary's public id has no extension; the format is kept beside it the same way.
    const publicId = `${folder}/${randomUUID()}`;
    const full = this.pathFor(`${publicId}.${ext}`);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, file.buffer);
    this.log.log(`stored ${publicId}.${ext} (${file.buffer.length} bytes)`);

    const version = Math.floor(Date.now() / 1000);
    return {
      public_id: publicId,
      version,
      signature: signParams({ public_id: publicId, version }, this.secret),
      format: ext,
      bytes: file.buffer.length,
      // Cloudinary's etag is the file's MD5, and the media row stores it to catch the same photo
      // uploaded twice. Same thing here, or that check would quietly stop working.
      etag: createHash('md5').update(file.buffer).digest('hex'),
      resource_type: params.type === 'private' ? 'image' : undefined,
    };
  }

  /** Deleting a file that is already gone is not an error: the row is going either way. */
  override async destroy(publicId: string) {
    for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf', 'mp4', 'mov']) {
      await rm(this.pathFor(`${publicId}.${ext}`), { force: true }).catch(() => undefined);
    }
  }
}
