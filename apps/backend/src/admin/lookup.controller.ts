// Phase G — the pickers.
//
// Several admin screens need to point something at a category, a city or a vendor: a commission
// rate, a coupon's restrictions. The lists that already exist for those are behind the roles that
// *own* them — `/v1/admin/cities` and `/v1/admin/categories` are super-only, and the vendor
// directory belongs to verifier and support — so a finance admin setting a rate or a coupon had no
// way to choose one.
//
// This is deliberately the narrowest thing that solves it: **ids and names, nothing else.** No
// phone numbers, no status, no owner, no counts. Every admin is signed in and already sees vendor
// names on bookings and payouts, so nothing here is new information; what it does not do is hand
// finance the vendor directory, which stays where it is.
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Db } from '../db/db.service';
import { AdminGuard } from './admin-auth';

class LookupQuery {
  /** Narrows the vendor list by name; the other two are short enough to send whole. */
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}

/** At most this many vendors, so a 2,000-vendor platform does not send 2,000 rows to a dropdown. */
const VENDOR_LIMIT = 50;

@UseGuards(AdminGuard)
@Controller('v1/admin/lookup')
export class AdminLookupController {
  constructor(private readonly db: Db) {}

  @Get()
  async lookup(@Query() query: LookupQuery) {
    const search = query.q?.trim() || null;
    const categories = await this.db.query('SELECT id, name_en AS name FROM categories WHERE is_active ORDER BY name_en');
    const cities = await this.db.query('SELECT id, name FROM cities WHERE is_active ORDER BY name');
    const vendors = await this.db.query(
      `SELECT id, business_name AS name FROM vendors
        WHERE status = 'approved' AND ($1::text IS NULL OR business_name ILIKE '%' || $1 || '%')
        ORDER BY business_name LIMIT $2`,
      [search, VENDOR_LIMIT],
    );
    return { categories: categories.rows, cities: cities.rows, vendors: vendors.rows };
  }
}
