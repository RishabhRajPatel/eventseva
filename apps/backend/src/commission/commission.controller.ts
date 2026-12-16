// Phase G, Module 2 — commission rates, over HTTP.
//
// Every route here is `finance` (and `super`, which passes everything), behind the admin guard that
// already checks the role on every request rather than trusting a hidden menu. Publishing or ending
// a rate also needs a fresh 2FA code: it is a change to what the platform charges, and the panel
// should not be able to make one from a session somebody left open.
//
// A rate is never edited. It is published with a period, and ended by closing it — so the numbers
// that charged a booking stay exactly as they were on the day it was charged.
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { StepUp } from '../admin/admin-2fa';
import {
  COMMISSION_KINDS, COMMISSION_SCOPES, CommissionKind, CommissionScope, CommissionService, MAX_FIXED_PAISE,
} from './commission.service';

class RuleListQuery {
  @IsOptional() @IsIn(COMMISSION_SCOPES as readonly string[]) scope?: CommissionScope;
  @IsOptional() @IsUUID() vendorId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) categoryId?: number;
  @IsOptional() @Type(() => Boolean) @IsBoolean() activeOnly?: boolean;
}

class EffectiveQuery {
  @IsUUID() vendorId: string;
  @IsOptional() @IsISO8601() at?: string;
}

/**
 * How many targets one bulk publish may carry.
 *
 * Above any real rollout and well below the point where one request becomes a migration: a batch
 * of five hundred would hold its transaction long enough to matter and is far likelier to be a
 * mistake than an intention.
 */
const MAX_BULK = 200;

class CreateRuleDto {
  @IsIn(COMMISSION_SCOPES as readonly string[]) scope: CommissionScope;
  @IsOptional() @IsInt() @Min(1) categoryId?: number;
  @IsOptional() @IsUUID() vendorId?: string;
  @IsIn(COMMISSION_KINDS as readonly string[]) kind: CommissionKind;
  /** Two decimal places, because 2.5% is a real commercial term. Never negative — the column agrees. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) percent?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_FIXED_PAISE) fixedPaise?: number;
  /** Left out, it starts now. Never in the past — see the service. */
  @IsOptional() @IsISO8601() effectiveFrom?: string;
  @IsOptional() @IsISO8601() effectiveTo?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

/** The same rate for many targets. `scope` decides which list is read; the other is ignored. */
class BulkRuleDto {
  @IsIn(['vendor', 'category']) scope: 'vendor' | 'category';
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_BULK) @IsUUID('4', { each: true }) vendorIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_BULK) @IsInt({ each: true }) @Min(1, { each: true }) categoryIds?: number[];
  @IsIn(COMMISSION_KINDS as readonly string[]) kind: CommissionKind;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) percent?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_FIXED_PAISE) fixedPaise?: number;
  @IsOptional() @IsISO8601() effectiveFrom?: string;
  @IsOptional() @IsISO8601() effectiveTo?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class CloseRuleDto {
  @IsOptional() @IsISO8601() effectiveTo?: string;
}

@UseGuards(AdminGuard)
@AdminRoles('finance')
@Controller('v1/admin/commission')
export class AdminCommissionController {
  constructor(private readonly commission: CommissionService) {}

  /** Every rate, newest first, with what it points at and how many bookings it has charged. */
  @Get('rules')
  rules(@Query() q: RuleListQuery) {
    return this.commission.list(q);
  }

  /**
   * What one vendor is charged right now — or would have been on any past day.
   *
   * The second half is the one support actually needs: "why was this booking charged 12%" is
   * answered by asking what the rate was on the day it was taken, not what it is today.
   */
  @Get('effective')
  effective(@Query() q: EffectiveQuery) {
    return this.commission.effectiveFor(q.vendorId, q.at ? new Date(q.at) : undefined);
  }

  @StepUp()
  @Post('rules')
  create(@Admin() admin: AdminContext, @Body() body: CreateRuleDto) {
    return this.commission.create(admin.adminId, body);
  }

  /**
   * One rate, many vendors or many categories.
   *
   * Each target is published on its own and every outcome comes back: `published` is what took,
   * `skipped` names each one that did not and why — almost always an overlapping rule somebody
   * published earlier. A rollout is not refused for the other ninety-nine because of it, and
   * nothing is skipped quietly.
   */
  @StepUp()
  @Post('rules/bulk')
  bulk(@Admin() admin: AdminContext, @Body() body: BulkRuleDto) {
    return this.commission.createMany(admin.adminId, body);
  }

  @StepUp()
  @Post('rules/:id/close')
  @HttpCode(HttpStatus.OK)
  close(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: CloseRuleDto) {
    return this.commission.close(admin.adminId, id, body.effectiveTo);
  }
}
