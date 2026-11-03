import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AppError } from '../common/errors';
import { PublicCache } from '../common/cache';
import { UPLOAD_RULES } from './cloudinary.service';
import { LocalMediaService } from './local-media.service';

/** Biggest thing any kind of upload may be; the signed params narrow it per kind. */
const MAX_BYTES = Math.max(...Object.values(UPLOAD_RULES).map((r) => r.maxBytes));

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};

/**
 * Local file storage, used instead of Cloudinary while developing (MEDIA_STORAGE=local, refused in
 * production). The apps upload exactly as they would to Cloudinary — same multipart fields, same
 * JSON back — so only the URL they are handed differs.
 *
 * No login on these routes: the signature the server handed out is what authorises the upload, and
 * a public id is what authorises a read, exactly as with Cloudinary's own URLs.
 */
@Controller('v1/uploads')
export class LocalUploadsController {
  constructor(private readonly local: LocalMediaService) {}

  /** Takes one file, the way Cloudinary's upload endpoint does. */
  @Post('local')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES, files: 1 } }))
  async upload(@UploadedFile() file: { buffer: Buffer; originalname: string } | undefined, @Body() fields: Record<string, string>) {
    if (!file) throw new AppError('VALIDATION', 'No file was sent.', HttpStatus.BAD_REQUEST, { field: 'file' });
    return this.local.accept(fields, file);
  }

  /**
   * A stored file. Cloudinary puts its transformations in the path (`w_400,c_pad/...`); there is
   * nothing here to resize with, so that segment is ignored and the original is served. Fine for
   * development, and the reason this mode is not allowed in production.
   */
  @PublicCache(300)
  @Get('file/*path')
  async serve(@Param('path') path: string | string[], @Res() res: Response) {
    const parts = Array.isArray(path) ? path : [path];
    // Drop a leading transformation segment, so the same URL shape works in both modes.
    const rest = parts.length > 1 && /^[a-z]_[^/]*$/.test(parts[0]) ? parts.slice(1) : parts;
    await this.send(rest.join('/'), res);
  }

  /** A private document (licence, vendor papers): only openable through a link we signed. */
  @Get('private')
  async privateFile(
    @Query('public_id') publicId: string,
    @Query('format') format: string,
    @Query('expires_at') expiresAt: string,
    @Query('signature') signature: string,
    @Res() res: Response,
  ) {
    this.local.checkPrivateLink(publicId, format, Number(expiresAt), signature);
    res.setHeader('Cache-Control', 'no-store');
    await this.send(`${publicId}.${format}`, res);
  }

  private async send(relative: string, res: Response) {
    // A public id carries no extension — Cloudinary picks the format from the URL (f_auto), so the
    // apps never send one. Try the id as given, then with each format this storage accepts.
    let full = this.local.pathFor(relative);
    let info = await stat(full).catch(() => null);
    if (!info?.isFile() && !extname(relative)) {
      for (const ext of Object.keys(CONTENT_TYPES)) {
        const candidate = this.local.pathFor(`${relative}.${ext}`);
        const found = await stat(candidate).catch(() => null);
        if (found?.isFile()) {
          full = candidate;
          info = found;
          break;
        }
      }
    }
    if (!info?.isFile()) throw new AppError('NOT_FOUND', 'File not found.', HttpStatus.NOT_FOUND);
    const ext = extname(full).slice(1).toLowerCase();
    res.setHeader('Content-Type', CONTENT_TYPES[ext] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(info.size));
    createReadStream(full).pipe(res);
  }
}
