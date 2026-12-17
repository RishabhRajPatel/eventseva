import { Body, Controller, Delete, Get, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUrl, Length, Matches, MaxLength, Min } from 'class-validator';
import { CATEGORY_ICONS } from '@eventseva/core';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { PRICING_UNITS, type PricingUnit } from '../vendors/vendor.queries';
import { checkTemplate } from '../engine/rules';
import { BOOKING_TYPES, type BookingTypeKey, type CategoryTemplate } from '../engine/types';
import { Admin, AdminContext, AdminGuard, AdminRoles } from './admin-auth';
import { writeAudit } from './audit';

class CreateCategoryDto {
  @IsString() @Length(2, 60) nameEn: string;
  @IsString() @Length(2, 60) nameHi: string;
  @IsIn(CATEGORY_ICONS) icon: string;
  @IsIn(PRICING_UNITS) defaultUnit: PricingUnit;
  /** Optional; made from the English name when left out. Used in links, so it never changes later. */
  @IsOptional() @Matches(/^[a-z][a-z0-9-]{1,39}$/, { message: 'slug: lowercase letters, digits and dashes' }) slug?: string;
  /**
   * Phase H, Module 4. Set to make this a subcategory of an existing top-level category. A child
   * inherits its parent's `bookingType` and `template` and may not change either — see the note on
   * the controller for why.
   */
  @IsOptional() @IsInt() @Min(1) parentId?: number;
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(500) imageUrl?: string;
}

class UpdateCategoryDto {
  @IsOptional() @IsString() @Length(2, 60) nameEn?: string;
  @IsOptional() @IsString() @Length(2, 60) nameHi?: string;
  @IsOptional() @IsIn(CATEGORY_ICONS) icon?: string;
  @IsOptional() @IsIn(PRICING_UNITS) defaultUnit?: PricingUnit;
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** How new services in this category are booked; existing services keep theirs. */
  @IsOptional() @IsIn(BOOKING_TYPES) bookingType?: BookingTypeKey;
  /** Vendor attributes, customer questions and default rules (checked on the server). */
  @IsOptional() @IsObject() template?: CategoryTemplate;
  @IsOptional() @IsIn(['wedding', 'entertainment', 'catering', 'transport', 'wedding_services', 'other']) groupKey?: string;
  /** `null` promotes a subcategory back to the top level; a number moves it under that parent. */
  @IsOptional() @IsInt() @Min(1) parentId?: number | null;
  /** `null` clears the image. */
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(500) imageUrl?: string | null;
}

class OrderDto {
  @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) ids: number[];
}

const COLUMNS = `c.id, c.slug, c.name_en AS "nameEn", c.name_hi AS "nameHi", c.icon, c.default_unit AS "defaultUnit",
  c.sort_order AS "sortOrder", c.is_active AS "isActive", c.booking_type AS "bookingType", c.group_key AS "groupKey", c.template,
  c.parent_id AS "parentId", c.image_url AS "imageUrl",
  (SELECT count(*)::int FROM categories k WHERE k.parent_id = c.id) AS "subcategories",
  (SELECT count(*)::int FROM vendors v WHERE v.category_id = c.id AND v.status = 'approved') AS "liveVendors",
  (SELECT count(*)::int FROM vendors v WHERE v.category_id = c.id) AS "allVendors"`;

/** "Bartan & Kitchen Equipment" → "bartan-kitchen-equipment". */
export const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'category';

const audit = (q: Queryable, adminId: string, action: string, id: number, before: object | null, after: object | null) =>
  writeAudit(q, adminId, action, 'category', String(id), before, after);

/**
 * The service types customers browse and vendors register under. Super admins only: a change shows
 * up in both apps at once. Categories are hidden instead of deleted, because vendors and old
 * bookings point at them.
 *
 * ## Phase H: subcategories, and what keeps them safe
 *
 * `parent_id` is NULL on every category that existed before this, which is what the apps show
 * today and what they keep showing. A subcategory is an optional refinement, not a migration.
 *
 * Two rules hold the rest of the system still while this changes:
 *
 *   1. **One level.** A subcategory cannot have subcategories. Arbitrary depth would turn every
 *      query that touches categories — twenty files of them — into a recursive CTE, for a shape
 *      nobody has asked for. A database trigger enforces this, not just the code below.
 *   2. **A child cannot change how things are booked.** `bookingType` and `template` are what the
 *      pricing engine validates services against, so a child inherits both from its parent and
 *      this controller refuses to set either on one. Without that rule, moving a vendor into a
 *      subcategory could silently change the rules the services they already sell were built
 *      under — which is exactly the "existing vendors and bookings remain valid" the brief asks
 *      for, stated as something the server enforces rather than something we remember.
 */
@UseGuards(AdminGuard)
@AdminRoles('super')
@Controller('v1/admin/categories')
export class AdminCategoriesController {
  constructor(private readonly db: Db) {}

  @Get()
  async list() {
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS} FROM categories c ORDER BY c.is_active DESC, c.sort_order, c.id`,
    );
    return { items: rows, icons: CATEGORY_ICONS, units: PRICING_UNITS };
  }

  /** The parent that a child inherits its booking rules from, or undefined for a top-level one. */
  private async parentOf(client: Queryable, parentId: number | null | undefined) {
    if (parentId == null) return undefined;
    const parent = await this.db.one(client, `SELECT id, parent_id AS "parentId", booking_type AS "bookingType", template FROM categories WHERE id = $1`, [parentId]);
    if (!parent) throw new AppError('NOT_FOUND', 'That parent category does not exist.', HttpStatus.BAD_REQUEST);
    if (parent.parentId !== null) {
      throw new AppError('CATEGORY_DEPTH', 'A subcategory cannot have subcategories of its own.', HttpStatus.BAD_REQUEST);
    }
    return parent;
  }

  @Post()
  async create(@Admin() admin: AdminContext, @Body() body: CreateCategoryDto) {
    return this.db.tx(async (client) => {
      const slug = body.slug ?? slugify(body.nameEn);
      const taken = await this.db.one(client, 'SELECT 1 FROM categories WHERE slug = $1 OR lower(name_en) = lower($2)', [slug, body.nameEn.trim()]);
      if (taken) throw new AppError('CATEGORY_EXISTS', 'A category with this name already exists.', HttpStatus.CONFLICT);
      const parent = await this.parentOf(client, body.parentId);
      // New categories go to the end of the visible list. A child inherits how it is booked.
      const row = await this.db.one<{ id: number }>(
        client,
        `INSERT INTO categories (slug, name_en, name_hi, icon, default_unit, parent_id, image_url, booking_type, template, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
                 COALESCE($8, 'slot'), COALESCE($9, '{}'::jsonb),
                 COALESCE((SELECT max(sort_order) + 1 FROM categories WHERE is_active), 1))
         RETURNING id`,
        [slug, body.nameEn.trim(), body.nameHi.trim(), body.icon, body.defaultUnit, body.parentId ?? null, body.imageUrl ?? null,
          parent?.bookingType ?? null, parent?.template ?? null],
      );
      await audit(client, admin.adminId, 'category.create', row!.id, null,
        { slug, nameEn: body.nameEn, nameHi: body.nameHi, parentId: body.parentId ?? null });
      return this.db.one(client, `SELECT ${COLUMNS} FROM categories c WHERE c.id = $1`, [row!.id]);
    });
  }

  @Patch(':id')
  async update(@Admin() admin: AdminContext, @Param('id', ParseIntPipe) id: number, @Body() body: UpdateCategoryDto) {
    return this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT ${COLUMNS} FROM categories c WHERE c.id = $1 FOR UPDATE`, [id]);
      if (!before) throw new AppError('NOT_FOUND', 'Category not found.', HttpStatus.NOT_FOUND);
      if (body.nameEn) {
        const dup = await this.db.one(client, 'SELECT 1 FROM categories WHERE lower(name_en) = lower($1) AND id <> $2', [body.nameEn.trim(), id]);
        if (dup) throw new AppError('CATEGORY_EXISTS', 'A category with this name already exists.', HttpStatus.CONFLICT);
      }
      // Where this category sits after the edit, which decides whether it may set booking rules.
      const parentAfter = body.parentId !== undefined ? body.parentId : before.parentId;
      const parent = await this.parentOf(client, parentAfter);
      if (parent && (body.bookingType !== undefined || body.template !== undefined)) {
        throw new AppError(
          'CATEGORY_INHERITS',
          'A subcategory is booked the same way as its parent. Change the parent instead.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (body.parentId != null && before.subcategories > 0) {
        throw new AppError('CATEGORY_DEPTH', 'This category has subcategories, so it cannot become one.', HttpStatus.CONFLICT);
      }
      // Becoming a child means adopting the parent's booking rules. For a category with no vendors
      // that is free; for one that already has them it would retroactively change the rules their
      // services and prices were built under, so it is refused outright. The admin can still make
      // the move by first changing the parent, or by creating the subcategory fresh.
      if (parent && parent.bookingType !== before.bookingType && before.allVendors > 0) {
        throw new AppError(
          'CATEGORY_WOULD_REPRICE',
          `${before.allVendors} vendor${before.allVendors === 1 ? '' : 's'} already sell under this category, and "${parent.bookingType}" is not how they are booked today. Moving it would change the rules their existing services were built under.`,
          HttpStatus.CONFLICT,
        );
      }
      // Hiding a parent would leave its children visible under nothing. Say so rather than cascade:
      // an admin who means to retire a whole branch should see how much of it there is.
      if (body.isActive === false && before.isActive) {
        const live = await this.db.one<{ n: number }>(client, 'SELECT count(*)::int AS n FROM categories WHERE parent_id = $1 AND is_active', [id]);
        if (live!.n) {
          throw new AppError(
            'CATEGORY_HAS_LIVE_CHILDREN',
            `Hide its ${live!.n} subcategor${live!.n === 1 ? 'y' : 'ies'} first.`,
            HttpStatus.CONFLICT,
          );
        }
      }

      const type = (parent?.bookingType ?? body.bookingType ?? before.bookingType) as BookingTypeKey;
      const template =
        parent ? parent.template
        : body.template !== undefined || body.bookingType !== undefined ? checkTemplate(type, body.template ?? before.template)
        : null;
      await client.query(
        `UPDATE categories SET name_en = COALESCE($2, name_en), name_hi = COALESCE($3, name_hi), icon = COALESCE($4, icon),
                default_unit = COALESCE($5, default_unit), is_active = COALESCE($6, is_active),
                booking_type = COALESCE($7, booking_type), template = COALESCE($8, template), group_key = COALESCE($9, group_key),
                parent_id = CASE WHEN $11 THEN $10::int ELSE parent_id END,
                image_url = CASE WHEN $13 THEN $12::text ELSE image_url END
          WHERE id = $1`,
        [id, body.nameEn?.trim() ?? null, body.nameHi?.trim() ?? null, body.icon ?? null, body.defaultUnit ?? null, body.isActive ?? null,
          parent ? parent.bookingType : body.bookingType ?? null, template, body.groupKey ?? null,
          body.parentId ?? null, body.parentId !== undefined,
          body.imageUrl ?? null, body.imageUrl !== undefined],
      );
      const after = await this.db.one(client, `SELECT ${COLUMNS} FROM categories c WHERE c.id = $1`, [id]);
      const action = body.isActive === false && before.isActive ? 'category.hide' : body.isActive && !before.isActive ? 'category.show' : 'category.update';
      await audit(client, admin.adminId, action, id, before, after);
      return after;
    });
  }

  /**
   * Removes a category nothing points at — one added by mistake, before any vendor registered
   * under it.
   *
   * **A category with vendors or bookings is never deleted.** `vendors.category_id` and every
   * booking's snapshot are how an old booking knows what was sold; deleting the row either breaks
   * that or rewrites history. So this refuses, names what is in the way, and points at hiding it
   * instead — which is what the existing `isActive` flag has always been for.
   */
  @Delete(':id')
  async remove(@Admin() admin: AdminContext, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT ${COLUMNS} FROM categories c WHERE c.id = $1 FOR UPDATE`, [id]);
      if (!before) throw new AppError('NOT_FOUND', 'Category not found.', HttpStatus.NOT_FOUND);

      const refs = await this.db.one<Record<string, number>>(
        client,
        `SELECT
           (SELECT count(*)::int FROM vendors WHERE category_id = $1) AS vendors,
           (SELECT count(*)::int FROM categories WHERE parent_id = $1) AS subcategories,
           (SELECT count(*)::int FROM commission_rules WHERE category_id = $1) AS "commissionRules",
           (SELECT count(*)::int FROM city_categories WHERE category_id = $1) AS "cityCoverage",
           (SELECT count(*)::int FROM coupons WHERE category_id = $1) AS coupons`,
        [id],
      );
      const blocking = Object.entries(refs!).filter(([, n]) => n > 0);
      if (blocking.length) {
        throw new AppError(
          'CATEGORY_IN_USE',
          `This category is used by ${blocking.map(([k, n]) => `${n} ${k}`).join(', ')}. Hide it instead — the records that point at it must keep working.`,
          HttpStatus.CONFLICT,
          { references: refs },
        );
      }
      await client.query('DELETE FROM categories WHERE id = $1', [id]);
      await audit(client, admin.adminId, 'category.delete', id, before, null);
      return { id, deleted: true };
    });
  }

  /** The order categories appear in the apps. Ids not listed keep their place after these. */
  @Put('order')
  async order(@Admin() admin: AdminContext, @Body() body: OrderDto) {
    await this.db.tx(async (client) => {
      await client.query(
        `UPDATE categories c SET sort_order = o.pos FROM unnest($1::int[]) WITH ORDINALITY AS o(id, pos) WHERE c.id = o.id`,
        [body.ids],
      );
      await audit(client, admin.adminId, 'category.order', 0, null, { ids: body.ids });
    });
    return this.list();
  }
}
