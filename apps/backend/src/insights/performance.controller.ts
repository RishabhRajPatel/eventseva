// Phase H, Module 7 — vendor performance over HTTP.
//
// Support's and finance's: support chases a vendor who keeps cancelling, finance decides whether
// to keep paying one who does. A verifier does KYC and has no use for it.
//
// See the note in `revenue.controller.ts` for why this is its own file rather than a second
// controller beside that one.
import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { RangeQuery } from '../common/date-range';
import { AdminGuard, AdminRoles } from '../admin/admin-auth';
import { PerformanceService } from './performance.service';

class PerformanceQuery extends RangeQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) cityId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) categoryId?: number;
  @IsOptional() @IsUUID() vendorId?: string;
  @IsOptional() @IsIn(['bookings', 'rating', 'cancellations']) sort?: 'bookings' | 'rating' | 'cancellations';
}

@UseGuards(AdminGuard)
@AdminRoles('support', 'finance')
@Controller('v1/admin/performance')
export class AdminPerformanceController {
  constructor(private readonly performance: PerformanceService) {}

  @Get()
  vendors(@Query() q: PerformanceQuery) {
    return this.performance.vendors(q);
  }

  @Get(':vendorId')
  vendor(@Param('vendorId', ParseUUIDPipe) vendorId: string, @Query() q: RangeQuery) {
    return this.performance.vendor(vendorId, q);
  }
}
