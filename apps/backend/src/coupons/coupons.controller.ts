import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { pickLanguage } from '../catalog/catalog.controller';
import { loadBookings } from '../bookings/booking.view';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { CouponsService } from './coupons.service';
import { describeCoupon } from './coupon.rules';
import { PublicCache } from '../common/cache';
import { writeAudit } from '../admin/audit';

class ApplyDto {
  @IsString() @Length(3, 20) code: string;
}

class CreateCouponDto {
  @Matches(/^[A-Za-z0-9]{3,20}$/, { message: 'code: 3–20 letters or digits' }) code: string;
  @IsString() @Length(2, 80) titleEn: string;
  @IsString() @Length(2, 80) titleHi: string;
  @IsIn(['percent', 'flat']) discountType: 'percent' | 'flat';
  /** Percent (1–100) or paise for flat. */
  @IsInt() @Min(1) @Max(10_000_000) discountValue: number;
  @IsOptional() @IsInt() @Min(100) maxDiscountPaise?: number;
  @IsOptional() @IsInt() @Min(0) minAmountPaise?: number;
  @IsOptional() @IsInt() @Min(1) categoryId?: number;
  @IsOptional() @IsBoolean() firstBookingOnly?: boolean;
  @IsOptional() @IsBoolean() isPublic?: boolean;
  @IsOptional() @IsInt() @Min(1) maxUses?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) perCustomerLimit?: number;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validUntil?: string;
  /** Empty or absent means every city. A list restricts it to those. */
  @IsOptional() @IsArray() @IsInt({ each: true }) @ArrayMaxSize(50) cityIds?: number[];
  /** Empty or absent means every vendor. */
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) @ArrayMaxSize(200) vendorIds?: string[];
}

/**
 * The **code** and the **discount type** never change once created: customers may already be
 * holding the code, and a coupon that turns from "10% off" into "₹10 off" after they were shown it
 * is a different coupon wearing the same name. Everything else can be edited, including the terms
 * the brief lists — the amount, the floor, the ceiling and the limits — because those only ever
 * affect redemptions that have not happened yet. Every redemption stores the discount it was given.
 */
class UpdateCouponDto {
  @IsOptional() @IsString() @Length(2, 80) titleEn?: string;
  @IsOptional() @IsString() @Length(2, 80) titleHi?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isPublic?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(10_000_000) discountValue?: number;
  @IsOptional() @IsInt() @Min(100) maxDiscountPaise?: number;
  @IsOptional() @IsInt() @Min(0) minAmountPaise?: number;
  @IsOptional() @IsInt() @Min(1) categoryId?: number;
  @IsOptional() @IsBoolean() firstBookingOnly?: boolean;
  @IsOptional() @IsInt() @Min(1) maxUses?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) perCustomerLimit?: number;
  @IsOptional() @IsDateString() validUntil?: string;
  @IsOptional() @IsArray() @IsInt({ each: true }) @ArrayMaxSize(50) cityIds?: number[];
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) @ArrayMaxSize(200) vendorIds?: string[];
}

class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

const PAGE_SIZE = 20;

const ADMIN_COLUMNS = `c.id, c.code, c.title_en AS "titleEn", c.title_hi AS "titleHi", c.discount_type AS "discountType",
  c.discount_value AS "discountValue", c.max_discount_paise AS "maxDiscountPaise", c.min_amount_paise AS "minAmountPaise",
  c.category_id AS "categoryId", cat.name_en AS "categoryName", c.first_booking_only AS "firstBookingOnly", c.is_public AS "isPublic",
  c.max_uses AS "maxUses", c.per_customer_limit AS "perCustomerLimit", c.valid_from AS "validFrom", c.valid_until AS "validUntil",
  c.is_active AS "isActive", c.created_at AS "createdAt",
  (SELECT count(*)::int FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'used') AS "usedCount",
  (SELECT count(*)::int FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'applied') AS "heldCount",
  (SELECT COALESCE(sum(discount_paise), 0)::int FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status = 'used') AS "discountGivenPaise",
  COALESCE((SELECT json_agg(json_build_object('id', ci.id, 'name', ci.name) ORDER BY ci.name)
              FROM coupon_cities cc JOIN cities ci ON ci.id = cc.city_id WHERE cc.coupon_id = c.id), '[]'::json) AS cities,
  COALESCE((SELECT json_agg(json_build_object('id', vv.id, 'name', vv.business_name) ORDER BY vv.business_name)
              FROM coupon_vendors cv JOIN vendors vv ON vv.id = cv.vendor_id WHERE cv.coupon_id = c.id), '[]'::json) AS vendors`;

const audit = (q: Queryable, adminId: string, action: string, id: number, before: object | null, after: object | null) =>
  writeAudit(q, adminId, action, 'coupon', String(id), before, after);

/** Customer app: offers banner, and adding a coupon to a booking before paying. */
@Controller('v1')
export class CouponsController {
  constructor(
    private readonly db: Db,
    private readonly coupons: CouponsService,
  ) {}

  /** Public offers that can still be used (no login needed). */
  @PublicCache(60)
  @Get('offers')
  async offers(@Headers('accept-language') acceptLanguage?: string) {
    const lang = pickLanguage(acceptLanguage);
    const { rows } = await this.db.query(
      `SELECT c.code, ${lang === 'hi' ? 'c.title_hi' : 'c.title_en'} AS title, c.discount_type, c.discount_value, c.max_discount_paise,
              c.min_amount_paise AS "minAmountPaise", c.first_booking_only AS "firstBookingOnly", c.valid_until AS "validUntil",
              CASE WHEN cat.id IS NULL THEN NULL ELSE json_build_object('slug', cat.slug, 'icon', cat.icon,
                'name', ${lang === 'hi' ? 'cat.name_hi' : 'cat.name_en'}) END AS category
         FROM coupons c LEFT JOIN categories cat ON cat.id = c.category_id
        WHERE c.is_active AND c.is_public AND c.valid_from <= now() AND (c.valid_until IS NULL OR c.valid_until > now())
          AND (c.max_uses IS NULL OR c.max_uses > (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.status <> 'released'))
        ORDER BY c.created_at DESC LIMIT 20`,
    );
    return {
      items: rows.map(({ discount_type, discount_value, max_discount_paise, ...r }) => ({
        ...r,
        discountType: discount_type,
        discountValue: discount_value,
        maxDiscountPaise: max_discount_paise,
        summary: describeCoupon({ discount_type, discount_value, max_discount_paise }, lang),
      })),
      language: lang,
    };
  }

  @UseGuards(AuthGuard)
  @Post('bookings/:id/coupon')
  @HttpCode(HttpStatus.OK)
  async apply(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ApplyDto) {
    await this.coupons.apply(auth.userId, id, body.code);
    return (await loadBookings(this.db, 'customer', { customerId: auth.userId, bookingId: id }))[0];
  }

  @UseGuards(AuthGuard)
  @Delete('bookings/:id/coupon')
  @HttpCode(HttpStatus.OK)
  async remove(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.coupons.remove(auth.userId, id);
    return (await loadBookings(this.db, 'customer', { customerId: auth.userId, bookingId: id }))[0];
  }
}

/** Admin: create and manage coupons. Super admins and finance (who watch the money). */
@UseGuards(AdminGuard)
@AdminRoles('finance')
@Controller('v1/admin/coupons')
export class AdminCouponsController {
  constructor(private readonly db: Db) {}

  @Get()
  async list(@Query() query: PageQuery) {
    const page = query.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT ${ADMIN_COLUMNS} FROM coupons c LEFT JOIN categories cat ON cat.id = c.category_id
        ORDER BY c.is_active DESC, c.created_at DESC LIMIT $1 OFFSET $2`,
      [PAGE_SIZE + 1, (page - 1) * PAGE_SIZE],
    );
    return { items: rows.slice(0, PAGE_SIZE), page, hasMore: rows.length > PAGE_SIZE };
  }

  @Post()
  async create(@Admin() admin: AdminContext, @Body() b: CreateCouponDto) {
    if (b.discountType === 'percent' && b.discountValue > 100) throw new AppError('VALIDATION', 'A percent discount can be at most 100.');
    if (b.validFrom && b.validUntil && new Date(b.validUntil) <= new Date(b.validFrom)) {
      throw new AppError('VALIDATION', 'The end date must be after the start date.');
    }
    return this.db.tx(async (client) => {
      const code = b.code.toUpperCase();
      if (await this.db.one(client, 'SELECT 1 FROM coupons WHERE code = $1', [code])) {
        throw new AppError('COUPON_EXISTS', 'This code is already taken.', HttpStatus.CONFLICT);
      }
      if (b.categoryId && !(await this.db.one(client, 'SELECT 1 FROM categories WHERE id = $1', [b.categoryId]))) {
        throw new AppError('CATEGORY_NOT_FOUND', 'Category not found.');
      }
      const row = await this.db.one<{ id: number }>(
        client,
        `INSERT INTO coupons (code, title_en, title_hi, discount_type, discount_value, max_discount_paise, min_amount_paise, category_id,
                              first_booking_only, is_public, max_uses, per_customer_limit, valid_from, valid_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($13, now()), $14) RETURNING id`,
        [code, b.titleEn.trim(), b.titleHi.trim(), b.discountType, b.discountValue, b.maxDiscountPaise ?? null, b.minAmountPaise ?? 0,
          b.categoryId ?? null, b.firstBookingOnly ?? false, b.isPublic ?? true, b.maxUses ?? null, b.perCustomerLimit ?? 1,
          b.validFrom ?? null, b.validUntil ?? null],
      );
      await this.setRestrictions(client, row!.id, b.cityIds, b.vendorIds);
      await audit(client, admin.adminId, 'coupon.create', row!.id, null, { ...b, code });
      return this.db.one(client, `SELECT ${ADMIN_COLUMNS} FROM coupons c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.id = $1`, [row!.id]);
    });
  }

  @Patch(':id')
  async update(@Admin() admin: AdminContext, @Param('id', ParseIntPipe) id: number, @Body() b: UpdateCouponDto) {
    return this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT ${ADMIN_COLUMNS} FROM coupons c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.id = $1`, [id]);
      if (!before) throw new AppError('NOT_FOUND', 'Coupon not found.', HttpStatus.NOT_FOUND);
      if (b.discountValue !== undefined && before.discountType === 'percent' && b.discountValue > 100) {
        throw new AppError('VALIDATION', 'A percent discount can be at most 100.');
      }
      if (b.categoryId && !(await this.db.one(client, 'SELECT 1 FROM categories WHERE id = $1', [b.categoryId]))) {
        throw new AppError('CATEGORY_NOT_FOUND', 'Category not found.');
      }
      await client.query(
        `UPDATE coupons SET title_en = COALESCE($2, title_en), title_hi = COALESCE($3, title_hi), is_active = COALESCE($4, is_active),
                is_public = COALESCE($5, is_public), max_uses = COALESCE($6, max_uses), valid_until = COALESCE($7, valid_until),
                discount_value = COALESCE($8, discount_value), max_discount_paise = COALESCE($9, max_discount_paise),
                min_amount_paise = COALESCE($10, min_amount_paise), category_id = COALESCE($11, category_id),
                first_booking_only = COALESCE($12, first_booking_only), per_customer_limit = COALESCE($13, per_customer_limit)
          WHERE id = $1`,
        [id, b.titleEn?.trim() ?? null, b.titleHi?.trim() ?? null, b.isActive ?? null, b.isPublic ?? null, b.maxUses ?? null, b.validUntil ?? null,
          b.discountValue ?? null, b.maxDiscountPaise ?? null, b.minAmountPaise ?? null, b.categoryId ?? null,
          b.firstBookingOnly ?? null, b.perCustomerLimit ?? null],
      );
      await this.setRestrictions(client, id, b.cityIds, b.vendorIds);
      const after = await this.db.one(client, `SELECT ${ADMIN_COLUMNS} FROM coupons c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.id = $1`, [id]);
      await audit(client, admin.adminId, 'coupon.update', id, before, after);
      return after;
    });
  }

  /**
   * Which cities and which vendors a coupon is for.
   *
   * `undefined` leaves the list alone; an array replaces it, and an **empty** array clears it —
   * which is how a restriction is removed, and why the two cases cannot be collapsed. No rows at
   * all means no restriction: an empty list restricts nothing rather than everything, which is the
   * reading that fails safe for the customer and loudly for the admin who meant the opposite.
   *
   * The ids are checked rather than trusted: a city or vendor that does not exist would otherwise
   * silently narrow a coupon to nothing.
   */
  private async setRestrictions(client: Queryable, couponId: number, cityIds?: number[], vendorIds?: string[]) {
    if (cityIds !== undefined) {
      const unique = [...new Set(cityIds)];
      if (unique.length) {
        const found = await client.query('SELECT id FROM cities WHERE id = ANY($1::int[])', [unique]);
        if (found.rows.length !== unique.length) throw new AppError('CITY_NOT_FOUND', 'One of those cities does not exist.');
      }
      await client.query('DELETE FROM coupon_cities WHERE coupon_id = $1', [couponId]);
      if (unique.length) {
        await client.query('INSERT INTO coupon_cities (coupon_id, city_id) SELECT $1, unnest($2::int[])', [couponId, unique]);
      }
    }
    if (vendorIds !== undefined) {
      const unique = [...new Set(vendorIds)];
      if (unique.length) {
        const found = await client.query('SELECT id FROM vendors WHERE id = ANY($1::uuid[])', [unique]);
        if (found.rows.length !== unique.length) throw new AppError('VENDOR_NOT_FOUND', 'One of those vendors does not exist.');
      }
      await client.query('DELETE FROM coupon_vendors WHERE coupon_id = $1', [couponId]);
      if (unique.length) {
        await client.query('INSERT INTO coupon_vendors (coupon_id, vendor_id) SELECT $1, unnest($2::uuid[])', [couponId, unique]);
      }
    }
  }
}
