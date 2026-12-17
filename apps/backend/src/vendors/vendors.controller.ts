import { Throttle } from '@nestjs/throttler';
import { Controller, Get, Headers, HttpStatus, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AppError } from '../common/errors';
import { Db } from '../db/db.service';
import { pickLanguage } from '../catalog/catalog.controller';
import { loadVendor } from './vendor.queries';
import { PublicCache } from '../common/cache';
import { VendorViewsService, viewerIdentity } from '../analytics/vendor-views.service';
import { pointOf, ROAD_FACTOR, SQL_STRAIGHT_KM, travelBetween } from '../bookings/travel';

/** `?area=Civil+Lines&area=Katra` arrives as an array; one of them arrives as a string. */
const asArray = ({ value }: { value: unknown }) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]);

const SORTS = ['recommended', 'rating', 'priceLow', 'name', 'nearest'] as const;
type Sort = (typeof SORTS)[number];

/**
 * What narrows a vendor list. The same filters decide the facet counts, so a count and the list it
 * opens can never disagree — `where()` below is written once and used by both.
 */
class VendorFilterQuery {
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  /** Text search on business name and area. */
  @IsOptional() @IsString() @MaxLength(60) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) cityId?: number;
  /** Areas exactly as vendors recorded them; several of them mean "any of these". */
  @IsOptional() @Transform(asArray) @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(80, { each: true }) area?: string[];
  /** Only vendors who have been rated, and at least this well. */
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(5) minRating?: number;
  /** Against the vendor's cheapest published service; a vendor with no price is not under a budget. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxPricePaise?: number;
  /** The event venue: each card gets `distanceKm` (estimated by road), and `sort=nearest` is allowed. */
  @IsOptional() @Type(() => Number) @IsLatitude() lat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() lng?: number;
}

class VendorSearchQuery extends VendorFilterQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @IsIn(SORTS) sort?: Sort;
}

class PointQuery {
  @Type(() => Number) @IsLatitude() lat: number;
  @Type(() => Number) @IsLongitude() lng: number;
}

class MonthQuery {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must look like 2026-11' }) month: string;
}

/**
 * What every vendor query filters on, over `v` and `c`, as `$1 … $4`. The price and the area are
 * not here: both are applied after `base` below, because a facet's own filter must not shrink its
 * own counts — "Civil Lines (3)" has to keep saying 3 while Civil Lines is the thing being shown.
 */
const FILTERS = `v.status = 'approved'
  AND ($1::text IS NULL OR c.slug = $1)
  AND ($2::int IS NULL OR v.city_id = $2)
  AND ($3::text IS NULL OR v.business_name ILIKE '%' || $3 || '%' OR v.area ILIKE '%' || $3 || '%')
  AND ($4::float8 IS NULL OR (v.rating_count > 0 AND v.rating_avg >= $4))`;

/** A vendor with no published price is not "under ₹5,000" — it is unknown, and unknown is not a match. */
const PRICE_FILTER = `($5::bigint IS NULL OR (price IS NOT NULL AND price <= $5))`;

/** Case-insensitive: two vendors may have typed the same locality differently. */
const AREA_FILTER = `($6::text[] IS NULL OR lower(coalesce(area, '')) = ANY($6))`;

/** `$1 … $6` for both queries; the list adds lat, lng, limit and offset after them. */
const filterValues = (q: VendorFilterQuery) => [
  q.category ?? null,
  q.cityId ?? null,
  q.q?.trim().replace(/[%_\\]/g, '\\$&') || null,
  q.minRating ?? null,
  q.maxPricePaise ?? null,
  q.area?.length ? q.area.map((a) => a.trim().toLowerCase()) : null,
];

/** What each sort puts first. Every one of them falls through to the same tie-break. */
const ORDER: Record<Sort, string> = {
  recommended: '',
  rating: 'rating_avg DESC, rating_count DESC,',
  priceLow: 'price ASC NULLS LAST,',
  name: 'lower(business_name) ASC,',
  nearest: 'distance_km ASC NULLS LAST,',
};
const TIE_BREAK = 'is_featured IS TRUE DESC, rating_avg DESC, rating_count DESC, approved_at DESC, id';

/** Customer app: browse and open vendors. Only approved vendors exist here. */
@Controller('v1/vendors')
export class VendorsController {
  constructor(
    private readonly db: Db,
    private readonly views: VendorViewsService,
  ) {}

  @PublicCache(30)
  @Get()
  async list(@Query() query: VendorSearchQuery, @Headers('accept-language') acceptLanguage?: string) {
    const lang = pickLanguage(acceptLanguage);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    if ((query.lat === undefined) !== (query.lng === undefined)) throw new AppError('VALIDATION', 'Send lat and lng together.');
    if (query.sort === 'nearest' && query.lat === undefined) throw new AppError('VALIDATION', 'Sorting by distance needs lat and lng.');
    // Estimated road km, to the nearest 0.5 km (the vendor's exact pin is never sent).
    const distance = `CASE WHEN $7::float8 IS NULL OR v.lat IS NULL THEN NULL
      ELSE round(${SQL_STRAIGHT_KM('$7::float8', '$8::float8', 'v.lat::float8', 'v.lng::float8')} * ${ROAD_FACTOR} * 2) / 2 END`;
    const { rows } = await this.db.query(
      `WITH base AS (
         SELECT v.id, v.business_name, v.area, left(v.about, 400) AS about,
                json_build_object('slug', c.slug, 'icon', c.icon, 'name', ${lang === 'hi' ? 'c.name_hi' : 'c.name_en'}) AS category,
                v.rating_avg::float AS rating_avg, v.rating_count,
                v.featured_until > now() AS is_featured,
                (SELECT json_build_object('publicId', m.public_id, 'width', m.width, 'height', m.height, 'blurhash', m.blurhash)
                   FROM media m WHERE m.vendor_id = v.id AND m.status = 'approved' AND m.type = 'photo'
                  ORDER BY m.is_cover DESC, m.sort_order LIMIT 1) AS cover,
                LEAST((SELECT min(price_paise) FROM services s WHERE s.vendor_id = v.id AND s.is_active AND s.booking_type = 'slot'),
                      (SELECT min(price_paise) FROM packages p WHERE p.vendor_id = v.id AND p.is_active)) AS price,
                (${distance})::float8 AS distance_km, v.service_radius_km, v.approved_at
           FROM vendors v JOIN categories c ON c.id = v.category_id
          WHERE ${FILTERS}
       ), matched AS (SELECT * FROM base WHERE ${PRICE_FILTER})
       SELECT id, business_name AS "businessName", area, about, category,
              rating_avg AS "ratingAvg", rating_count AS "ratingCount", is_featured AS "isFeatured", cover,
              price AS "startingPricePaise", distance_km AS "distanceKm", service_radius_km AS "serviceRadiusKm"
         FROM matched
        WHERE ${AREA_FILTER}
        ORDER BY ${ORDER[query.sort ?? 'recommended']} ${TIE_BREAK}
        LIMIT $9 OFFSET $10`,
      [...filterValues(query), query.lat ?? null, query.lng ?? null, limit + 1, (page - 1) * limit],
    );
    return {
      items: rows.slice(0, limit).map((r) => ({ ...r, isFeatured: !!r.isFeatured })),
      page,
      hasMore: rows.length > limit,
      language: lang,
    };
  }

  /**
   * How many vendors the current filters match, and which areas they are in. A list page draws its
   * sidebar from this, so every count beside a checkbox is the number of vendors ticking it would
   * really show — counted over the whole result, not the page that happens to be on screen.
   */
  @PublicCache(30)
  @Get('facets')
  async facets(@Query() query: VendorFilterQuery) {
    const row = await this.db.one<{ total: number; areas: { area: string; count: number }[] }>(
      this.db,
      `WITH base AS (
         SELECT v.area,
                LEAST((SELECT min(price_paise) FROM services s WHERE s.vendor_id = v.id AND s.is_active AND s.booking_type = 'slot'),
                      (SELECT min(price_paise) FROM packages p WHERE p.vendor_id = v.id AND p.is_active)) AS price
           FROM vendors v JOIN categories c ON c.id = v.category_id
          WHERE ${FILTERS}
       ), matched AS (SELECT * FROM base WHERE ${PRICE_FILTER})
       SELECT (SELECT count(*)::int FROM matched WHERE ${AREA_FILTER}) AS total,
              coalesce((SELECT json_agg(a) FROM (
                SELECT area, count(*)::int AS count FROM matched
                 WHERE area IS NOT NULL AND btrim(area) <> ''
                 GROUP BY area ORDER BY count(*) DESC, area ASC LIMIT 30) a), '[]'::json) AS areas`,
      filterValues(query),
    );
    return { total: row?.total ?? 0, areas: row?.areas ?? [] };
  }

  /** Busy slots in a month, for the date picker. Why a slot is busy (booked or blocked) is not shown. */
  @Get(':id/availability')
  async availability(@Param('id', ParseUUIDPipe) id: string, @Query() query: MonthQuery) {
    const { rows } = await this.db.query(
      `SELECT a.day, a.slot FROM availability a JOIN vendors v ON v.id = a.vendor_id
        WHERE v.id = $1 AND v.status = 'approved' AND to_char(a.day, 'YYYY-MM') = $2 ORDER BY a.day, a.slot`,
      [id, query.month],
    );
    return { month: query.month, busy: rows };
  }

  /**
   * How far this vendor would travel to a venue, before booking (road estimate, rounded; the vendor's
   * own pin is never sent). null when the vendor has not set a location.
   */
  // Tighter limit: many lookups from different points could be used to work out a vendor's base.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @PublicCache(300)
  @Get(':id/travel')
  async travel(@Param('id', ParseUUIDPipe) id: string, @Query() query: PointQuery) {
    const v = await this.db.one<{ lat: string | null; lng: string | null; service_radius_km: number | null }>(
      this.db,
      `SELECT lat, lng, service_radius_km FROM vendors WHERE id = $1 AND status = 'approved'`,
      [id],
    );
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'This vendor is not available.', HttpStatus.NOT_FOUND);
    return { travel: travelBetween(pointOf(v.lat, v.lng), { lat: query.lat, lng: query.lng }, v.service_radius_km) };
  }

  @PublicCache(30)
  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Headers('accept-language') acceptLanguage?: string) {
    const v = await loadVendor(this.db, id, pickLanguage(acceptLanguage), 'public');
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'This vendor is not available.', HttpStatus.NOT_FOUND);
    // Counted after the vendor is known to exist, so a wrong id is a miss and not a view, and
    // without waiting: the profile is already on its way out. The 30-second cache above means a
    // customer flicking back and forth is one view, which is the number a vendor wants anyway.
    this.views.recordQuietly(id, viewerIdentity(req.ip, req.get('user-agent')));
    return v;
  }
}
