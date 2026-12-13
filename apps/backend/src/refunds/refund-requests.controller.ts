// Phase G, Module 4 — refund requests, over HTTP.
//
// Deciding one is `finance` work and needs a fresh 2FA code, because approving is the moment money
// leaves: it calls the same `adminRefund` the panel's manual refund button has always called, with
// the same caps and the same audit row. Reading the queue is `finance` and `support`, because
// support answers the phone call that produced the request.
//
// Asking is open to whoever the money is about — a customer on their own booking, a vendor on
// theirs — and the *route* decides which of those a caller is. Nothing takes a role from the body.
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { StepUp } from '../admin/admin-2fa';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import { REFUND_REQUEST_STATUSES, RefundRequestsService, RefundRequestStatus } from './refund-requests.service';

const MAX_PAISE = 100_000_000;

class AskDto {
  @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise: number;
  @IsString() @Length(3, 500) reason: string;
  @IsOptional() @IsUUID() disputeId?: string;
  /** Admin only — the service refuses it from anybody else rather than quietly ignoring it. */
  @IsOptional() @IsBoolean() fromVendorPayout?: boolean;
  /**
   * The caller's own key for "this request". A retried POST with the same key returns the request
   * it already made rather than making a second one.
   */
  @IsOptional() @IsString() @Length(8, 120) idempotencyKey?: string;
}

class ListQuery {
  @IsOptional() @IsIn(REFUND_REQUEST_STATUSES as readonly string[]) status?: RefundRequestStatus;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() pending?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class DecisionDto {
  @IsOptional() @IsString() @Length(3, 500) note?: string;
}

class RejectDto {
  @IsString() @Length(3, 500) note: string;
}

@UseGuards(AdminGuard)
@AdminRoles('finance', 'support')
@Controller('v1/admin/refund-requests')
export class AdminRefundRequestsController {
  constructor(private readonly requests: RefundRequestsService) {}

  @Get()
  list(@Query() q: ListQuery) {
    return this.requests.list(q);
  }

  /** Every request and every refund on one booking, with what is still refundable. */
  @Get('bookings/:bookingId')
  forBooking(@Admin() admin: AdminContext, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.requests.forBooking({ role: 'admin', adminId: admin.adminId }, bookingId);
  }

  /** The team raising one on somebody's behalf. */
  @Post('bookings/:bookingId')
  ask(@Admin() admin: AdminContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: AskDto) {
    return this.requests.create({ role: 'admin', adminId: admin.adminId }, bookingId, body);
  }

  /** The money moves here, and only here. Finance only, and only with a fresh 2FA code. */
  @AdminRoles('finance')
  @StepUp()
  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  approve(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: DecisionDto) {
    return this.requests.approve(admin.adminId, id, body.note);
  }

  @AdminRoles('finance')
  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  reject(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RejectDto) {
    return this.requests.reject(admin.adminId, id, body.note);
  }
}

/** The customer's side: their own booking, and what is still refundable on it. */
@UseGuards(AuthGuard)
@Controller('v1/bookings/:bookingId/refund-requests')
export class CustomerRefundRequestsController {
  constructor(private readonly requests: RefundRequestsService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.requests.forBooking({ role: 'customer', userId: auth.userId }, bookingId);
  }

  @Post()
  ask(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: AskDto) {
    return this.requests.create({ role: 'customer', userId: auth.userId }, bookingId, body);
  }
}

/** The vendor's side, through the partner app guard, on their own bookings only. */
@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner/bookings/:bookingId/refund-requests')
export class PartnerRefundRequestsController {
  constructor(private readonly requests: RefundRequestsService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.requests.forBooking({ role: 'vendor', userId: auth.userId }, bookingId);
  }

  @Post()
  ask(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: AskDto) {
    return this.requests.create({ role: 'vendor', userId: auth.userId }, bookingId, body);
  }
}
