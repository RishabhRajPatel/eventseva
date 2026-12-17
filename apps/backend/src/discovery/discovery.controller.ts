// Two things a customer does before they book: put vendors side by side, and look at pictures.
//
// Comparison is read-only and deliberately keeps no state. A comparison list is a handful of ids the
// customer is holding in their head for ten minutes; storing it server-side would buy nothing and
// add a thing to own, expire and leak. The one part that cannot live on the client is availability,
// because only the server knows what is already booked — and that answer is a *look*, never a hold.
//
// The gallery is the opposite shape: written rarely by admins, read constantly by everyone, so
// drafts and published rows are separated by `is_published` and nothing on the customer path can
// set it.
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { AppError } from '../common/errors';
import { PublicCache } from '../common/cache';
import { Db } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { Admin, AdminGuard, AdminRoles } from '../admin/admin-auth';
import type { AdminContext } from '../admin/admin-auth';
import { CloudinaryService } from '../media/cloudinary.service';
import { pickLanguage } from '../catalog/catalog.controller';
import { pointOf, ROAD_FACTOR, SQL_STRAIGHT_KM } from '../bookings/travel';

/** Four fits on a phone screen and is as many as anyone actually weighs at once. */
const MAX_COMPARE = 4;
const GALLERY_PAGE = 24;

/** `?ids=a,b,c` and `?ids=a&ids=b` both arrive here; one of them arrives as a string. */
const asList = ({ value }: { value: unknown }) =>
  (Array.isArray(value) ? value : String(value ?? '').split(',')).map((v) => String(v).trim()).filter(Boolean);

class CompareQuery {
  @Transform(asList) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_COMPARE) @ArrayUnique() @IsUUID('all', { each: true }) ids: string[];
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'day must look like 2027-03-10' }) day?: string;
  @IsOptional() @IsIn(['full', 'day', 'night']) slot?: 'full' | 'day' | 'night';
  /** Where the event is, so the distance column means something. Both or neither. */
  @IsOptional() @Type(() => Number) @IsLatitude() lat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() lng?: number;
}

class GalleryQuery {
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @IsString() @MaxLength(60) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
}

class SaveDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ItemDto {
  @IsUUID() categoryId: string;
  @IsString() @Length(1, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsString() @MaxLength(255) publicId: string;
  @IsInt() @Min(1) @Max(20_000) width: number;
  @IsInt() @Min(1) @Max(20_000) height: number;
  @IsOptional() @IsString() @MaxLength(100) blurhash?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(30, { each: true }) tags?: string[];
}

class UpdateItemDto {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @Length(1, 120) title?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(30, { each: true }) tags?: string[];
  @IsOptional() @IsBoolean() isPublished?: boolean;
}

// ======================================================================== comparison

@Controller('v1/compare')
export class VendorCompareController {
  constructor(private readonly db: Db) {}

  /**
   * Several vendors, the same columns, one request.
   *
   * Thirty seconds of cache: long enough that flicking between two vendors is one query, short
   * enough that a slot booked while the customer was deciding does not stay green for long. The
   * answer carries `checkedAt` so the app can say how fresh it is rather than implying it is live.
   */
  @PublicCache(30)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('vendors')
  async compare(@Query() query: CompareQuery, @Headers('accept-language') acceptLanguage?: string) {
    const lang = pickLanguage(acceptLanguage);
    const here = query.lat !== undefined && query.lng !== undefined ? pointOf(query.lat, query.lng) : null;

    // One statement for everything that does not depend on the date: no query per vendor, and no
    // list the caller has to stitch together.
    const { rows } = await this.db.query<Record<string, unknown>>(
      `SELECT v.id, v.business_name AS "businessName", v.area, v.status,
              v.rating_avg AS "ratingAvg", v.rating_count AS "ratingCount",
              (v.featured_until IS NOT NULL AND v.featured_until > now()) AS "featured", v.approved_at IS NOT NULL AS verified,
              c.slug AS "categorySlug", ${lang === 'hi' ? 'c.name_hi' : 'c.name_en'} AS "categoryName",
              ci.name AS "cityName",
              ${here ? `round((${SQL_STRAIGHT_KM('v.lat', 'v.lng', String(query.lat), String(query.lng))}) * ${ROAD_FACTOR})` : 'NULL'} AS "distanceKm",
              (SELECT min(s.price_paise) FROM services s WHERE s.vendor_id = v.id AND s.is_active) AS "fromPaise",
              (SELECT count(*)::int FROM services s WHERE s.vendor_id = v.id AND s.is_active) AS "serviceCount",
              (SELECT count(*)::int FROM inventory_items i WHERE i.vendor_id = v.id AND i.is_active AND i.deleted_at IS NULL) AS "rentalItemCount",
              (SELECT count(*)::int FROM media m WHERE m.vendor_id = v.id AND m.status = 'approved' AND m.type = 'photo') AS "photoCount"
         FROM vendors v
         JOIN categories c ON c.id = v.category_id
         JOIN cities ci ON ci.id = v.city_id
        WHERE v.id = ANY($1::uuid[]) AND v.status = 'approved'`,
      [query.ids],
    );

    // Busy days come from the same table the booking engine writes, so a comparison cannot disagree
    // with what a booking would decide a second later.
    const busy = new Set<string>();
    if (query.day) {
      const { rows: taken } = await this.db.query<{ vendor_id: string; slot: string }>(
        `SELECT vendor_id, slot FROM availability WHERE vendor_id = ANY($1::uuid[]) AND day = $2`,
        [query.ids, query.day],
      );
      for (const t of taken) busy.add(`${t.vendor_id}:${t.slot}`);
    }

    const wanted = query.slot ?? 'full';
    const items = rows.map((v: Record<string, unknown>) => {
      const id = v.id as string;
      // 'full' collides with both halves of the day, so a vendor with a morning booking is not free
      // for a whole-day event even though nothing says 'full'.
      const clash = query.day
        ? busy.has(`${id}:${wanted}`) || (wanted === 'full' ? busy.has(`${id}:day`) || busy.has(`${id}:night`) : busy.has(`${id}:full`))
        : null;
      return {
        ...v,
        id,
        fromPaise: v.fromPaise === null ? null : Number(v.fromPaise),
        distanceKm: v.distanceKm === null ? null : Number(v.distanceKm),
        /** null when no date was asked about — "unknown" and "free" must not look the same. */
        available: query.day ? !clash : null,
      };
    });

    // Ids that matched nothing are named rather than silently dropped: the app has to be able to
    // say "this vendor is no longer available" instead of quietly showing three of four columns.
    const found = new Set(items.map((i) => i.id as string));
    return {
      day: query.day ?? null,
      slot: query.day ? wanted : null,
      checkedAt: new Date().toISOString(),
      /** A comparison is a look at the diary, never a hold on it. */
      reserved: false,
      items,
      missing: query.ids.filter((id) => !found.has(id)),
    };
  }
}

// ======================================================================== gallery, public + customer

@Controller('v1/inspiration')
export class InspirationController {
  constructor(private readonly db: Db) {}

  @PublicCache(300)
  @Get('categories')
  async categories(@Headers('accept-language') acceptLanguage?: string) {
    const lang = pickLanguage(acceptLanguage);
    const { rows } = await this.db.query(
      `SELECT c.id, c.key, ${lang === 'hi' ? 'c.name_hi' : 'c.name_en'} AS name,
              (SELECT count(*)::int FROM inspiration_items i WHERE i.category_id = c.id AND i.is_published) AS "itemCount"
         FROM inspiration_categories c WHERE c.is_active ORDER BY c.sort_order, c.key`,
    );
    return { items: rows };
  }

  /** Published pictures only. Cached, because this is the same for everybody who asks. */
  @PublicCache(120)
  @Get()
  async gallery(@Query() query: GalleryQuery) {
    const page = query.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT i.id, i.title, i.description, i.public_id AS "publicId", i.width, i.height, i.blurhash, i.tags,
              c.key AS "categoryKey", i.created_at AS "createdAt"
         FROM inspiration_items i JOIN inspiration_categories c ON c.id = i.category_id
        WHERE i.is_published
          AND ($1::text IS NULL OR c.key = $1)
          AND ($2::text IS NULL
               OR to_tsvector('simple', i.title || ' ' || COALESCE(i.description, '')) @@ plainto_tsquery('simple', $2)
               OR i.tags && ARRAY[lower($2)])
        ORDER BY i.created_at DESC
        LIMIT $3 OFFSET $4`,
      [query.category ?? null, query.q ?? null, GALLERY_PAGE + 1, (page - 1) * GALLERY_PAGE],
    );
    return { items: rows.slice(0, GALLERY_PAGE), page, hasMore: rows.length > GALLERY_PAGE };
  }

  @PublicCache(300)
  @Get(':id')
  async item(@Param('id', ParseUUIDPipe) id: string) {
    const row = await this.db.one(
      this.db,
      `SELECT i.id, i.title, i.description, i.public_id AS "publicId", i.width, i.height, i.blurhash, i.tags,
              c.key AS "categoryKey"
         FROM inspiration_items i JOIN inspiration_categories c ON c.id = i.category_id
        WHERE i.id = $1 AND i.is_published`,
      [id],
    );
    // A draft and a deleted picture answer the same way: the gallery only ever admits to published rows.
    if (!row) throw new AppError('INSPIRATION_NOT_FOUND', 'This idea is not available.', HttpStatus.NOT_FOUND);
    return row;
  }
}

@UseGuards(AuthGuard)
@Controller('v1/me/inspiration')
export class SavedInspirationController {
  constructor(private readonly db: Db) {}

  @Get()
  async saved(@Auth() auth: AuthContext, @Query() query: GalleryQuery) {
    const page = query.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT i.id, i.title, i.public_id AS "publicId", i.width, i.height, i.blurhash, i.tags,
              c.key AS "categoryKey", s.note, s.created_at AS "savedAt"
         FROM inspiration_saves s
         JOIN inspiration_items i ON i.id = s.item_id
         JOIN inspiration_categories c ON c.id = i.category_id
        WHERE s.customer_id = $1 AND i.is_published
        ORDER BY s.created_at DESC LIMIT $2 OFFSET $3`,
      [auth.userId, GALLERY_PAGE + 1, (page - 1) * GALLERY_PAGE],
    );
    return { items: rows.slice(0, GALLERY_PAGE), page, hasMore: rows.length > GALLERY_PAGE };
  }

  /** Saving twice is the same save; the note is replaced rather than a second row appearing. */
  @Put(':id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async save(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: SaveDto) {
    const exists = await this.db.one(this.db, `SELECT 1 FROM inspiration_items WHERE id = $1 AND is_published`, [id]);
    if (!exists) throw new AppError('INSPIRATION_NOT_FOUND', 'This idea is not available.', HttpStatus.NOT_FOUND);
    await this.db.query(
      `INSERT INTO inspiration_saves (customer_id, item_id, note) VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, item_id) DO UPDATE SET note = EXCLUDED.note`,
      [auth.userId, id, body.note ?? null],
    );
    return { saved: true };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unsave(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    const { rowCount } = await this.db.query(`DELETE FROM inspiration_saves WHERE customer_id = $1 AND item_id = $2`, [auth.userId, id]);
    if (!rowCount) throw new AppError('INSPIRATION_NOT_SAVED', 'This idea is not in your saved list.', HttpStatus.NOT_FOUND);
  }
}

// ======================================================================== gallery, admin

@UseGuards(AdminGuard)
@AdminRoles('super')
@Controller('v1/admin/inspiration')
export class AdminInspirationController {
  constructor(
    private readonly db: Db,
    private readonly cloudinary: CloudinaryService,
  ) {}

  /** Admins see drafts too — that is the whole difference between this list and the public one. */
  @Get()
  async list(@Query() query: GalleryQuery) {
    const page = query.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT i.id, i.title, i.description, i.public_id AS "publicId", i.width, i.height, i.tags,
              i.is_published AS "isPublished", c.key AS "categoryKey", i.created_at AS "createdAt"
         FROM inspiration_items i JOIN inspiration_categories c ON c.id = i.category_id
        WHERE ($1::text IS NULL OR c.key = $1)
        ORDER BY i.created_at DESC LIMIT $2 OFFSET $3`,
      [query.category ?? null, GALLERY_PAGE + 1, (page - 1) * GALLERY_PAGE],
    );
    return { items: rows.slice(0, GALLERY_PAGE), page, hasMore: rows.length > GALLERY_PAGE };
  }

  /**
   * A signature for one upload into the gallery's own folder.
   *
   * The folder is inside the signature, so this cannot be used to write into a vendor's media, and
   * there is no endpoint anywhere that accepts an unsigned file.
   */
  @Post('uploads/sign')
  @HttpCode(HttpStatus.OK)
  async sign() {
    return this.cloudinary.signInspirationUpload();
  }

  @Post()
  async create(@Admin() admin: AdminContext, @Body() body: ItemDto) {
    const category = await this.db.one(this.db, `SELECT 1 FROM inspiration_categories WHERE id = $1 AND is_active`, [body.categoryId]);
    if (!category) throw new AppError('CATEGORY_NOT_FOUND', 'That heading does not exist.', HttpStatus.BAD_REQUEST, { field: 'categoryId' });
    const { rows } = await this.db.query(
      `INSERT INTO inspiration_items (category_id, title, description, public_id, width, height, blurhash, tags, created_by)
       VALUES ($1, btrim($2), $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, title, is_published AS "isPublished"`,
      [body.categoryId, body.title, body.description ?? null, body.publicId, body.width, body.height,
        body.blurhash ?? null, (body.tags ?? []).map((t) => t.toLowerCase()), admin.adminId],
    );
    // Created as a draft on purpose: a picture reaches customers only when somebody publishes it.
    return rows[0];
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateItemDto) {
    const { rows } = await this.db.query(
      `UPDATE inspiration_items SET
          category_id = COALESCE($2::uuid, category_id),
          title = COALESCE(btrim($3::text), title),
          description = CASE WHEN $4::boolean THEN $5::text ELSE description END,
          tags = COALESCE($6::text[], tags),
          is_published = COALESCE($7::boolean, is_published),
          updated_at = now()
        WHERE id = $1
       RETURNING id, title, is_published AS "isPublished"`,
      [id, body.categoryId ?? null, body.title ?? null, body.description !== undefined, body.description ?? null,
        body.tags ? body.tags.map((t) => t.toLowerCase()) : null, body.isPublished ?? null],
    );
    if (!rows.length) throw new AppError('INSPIRATION_NOT_FOUND', 'This idea is not available.', HttpStatus.NOT_FOUND);
    return rows[0];
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const { rowCount } = await this.db.query(`DELETE FROM inspiration_items WHERE id = $1`, [id]);
    if (!rowCount) throw new AppError('INSPIRATION_NOT_FOUND', 'This idea is not available.', HttpStatus.NOT_FOUND);
  }
}
