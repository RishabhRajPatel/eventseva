// Phase G, Module 3 — disputes, over HTTP.
//
// Three controllers, one per audience, for the same reason Phase E has three: the *route* is what
// decides who the caller is, so a customer's request can never be read as a vendor's by passing a
// different id. Nothing here takes a role from the body.
//
//   * admin    — the queue, the case file, notes, evidence requests and the decision
//   * customer — their own bookings only, raise and answer
//   * vendor   — their own bookings only, raise and answer
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import {
  DISPUTE_DECISIONS, DISPUTE_KINDS, DISPUTE_STATUSES, DisputeDecision, DisputeKind, DisputeStatus, DisputesService,
} from './disputes.service';

const MAX_PAISE = 100_000_000;

class OpenDisputeDto {
  @IsIn(DISPUTE_KINDS as readonly string[]) kind: DisputeKind;
  @IsString() @Length(3, 200) subject: string;
  @IsString() @Length(3, 4000) details: string;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) amountPaise?: number;
  @IsOptional() @IsUUID() chargeId?: string;
  @IsOptional() @IsUUID() damageReportId?: string;
}

class ListQuery {
  @IsOptional() @IsIn(DISPUTE_STATUSES as readonly string[]) status?: DisputeStatus;
  @IsOptional() @IsIn(DISPUTE_KINDS as readonly string[]) kind?: DisputeKind;
  @IsOptional() @IsUUID() assignedTo?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() live?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class NoteDto {
  @IsString() @Length(1, 4000) note: string;
  /** Admin only, and refused for anybody else by the service rather than by this flag. */
  @IsOptional() @IsBoolean() internal?: boolean;
}

class EvidenceDto {
  @IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(255, { each: true }) photoIds?: string[];
  @IsOptional() @IsString() @MaxLength(4000) note?: string;
}

class RequestEvidenceDto {
  @IsIn(['customer', 'vendor']) from: 'customer' | 'vendor';
  @IsString() @Length(3, 4000) note: string;
}

class AssignDto {
  @IsUUID() adminId: string;
}

class ResolveDto {
  @IsIn(DISPUTE_DECISIONS as readonly string[]) decision: DisputeDecision;
  @IsString() @Length(3, 4000) note: string;
}

class ReasonDto {
  @IsString() @Length(3, 4000) note: string;
}

/**
 * Admin. `support` handles the arguments and `finance` the ones about money, so both roles reach
 * these; `super` passes everything. A `verifier` does KYC and has no business in a case file.
 *
 * **`dispute-cases`, not `disputes`.** `GET /v1/admin/disputes` already existed and already means
 * something else — the charges and inspection records a customer marked as disputed, which is where
 * the *money* on an argument is settled. Mounting this on the same path silently shadowed it, and
 * the panel's own disputes page started receiving a list it could not read. Two different things
 * get two different paths.
 */
@UseGuards(AdminGuard)
@AdminRoles('support', 'finance')
@Controller('v1/admin/dispute-cases')
export class AdminDisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get()
  list(@Query() q: ListQuery) {
    return this.disputes.list(q);
  }

  @Get(':id')
  get(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disputes.get({ role: 'admin', adminId: admin.adminId }, id);
  }

  /** Opening one on somebody's behalf — a phone call that turns into a case. */
  @Post('bookings/:bookingId')
  open(@Admin() admin: AdminContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: OpenDisputeDto) {
    return this.disputes.open({ role: 'admin', adminId: admin.adminId }, bookingId, body);
  }

  @Post(':id/assign')
  @HttpCode(HttpStatus.OK)
  assign(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssignDto) {
    return this.disputes.assign(admin.adminId, id, body.adminId);
  }

  @Post(':id/note')
  @HttpCode(HttpStatus.OK)
  note(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.disputes.note({ role: 'admin', adminId: admin.adminId }, id, body.note, body.internal ?? false);
  }

  @Post(':id/evidence')
  @HttpCode(HttpStatus.OK)
  evidence(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EvidenceDto) {
    return this.disputes.addEvidence({ role: 'admin', adminId: admin.adminId }, id, body);
  }

  @Post(':id/request-evidence')
  @HttpCode(HttpStatus.OK)
  request(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RequestEvidenceDto) {
    return this.disputes.requestEvidence(admin.adminId, id, body.from, body.note);
  }

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  review(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disputes.review(admin.adminId, id);
  }

  @Post(':id/escalate')
  @HttpCode(HttpStatus.OK)
  escalate(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonDto) {
    return this.disputes.escalate(admin.adminId, id, body.note);
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  resolve(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ResolveDto) {
    return this.disputes.resolve(admin.adminId, id, body.decision, body.note);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  reject(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonDto) {
    return this.disputes.reject(admin.adminId, id, body.note);
  }

  @Post(':id/reopen')
  @HttpCode(HttpStatus.OK)
  reopen(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonDto) {
    return this.disputes.reopen(admin.adminId, id, body.note);
  }
}

/** The customer's side: their own bookings, and nothing else. */
@UseGuards(AuthGuard)
@Controller('v1/bookings/:bookingId/disputes')
export class CustomerDisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Post()
  open(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: OpenDisputeDto) {
    return this.disputes.open({ role: 'customer', userId: auth.userId }, bookingId, body);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disputes.get({ role: 'customer', userId: auth.userId }, id);
  }

  @Post(':id/evidence')
  @HttpCode(HttpStatus.OK)
  evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EvidenceDto) {
    return this.disputes.addEvidence({ role: 'customer', userId: auth.userId }, id, body);
  }

  @Post(':id/note')
  @HttpCode(HttpStatus.OK)
  note(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.disputes.note({ role: 'customer', userId: auth.userId }, id, body.note, false);
  }
}

/** The vendor's side, through the partner app guard, on their own bookings only. */
@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner')
export class PartnerDisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Post('bookings/:bookingId/disputes')
  open(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string, @Body() body: OpenDisputeDto) {
    return this.disputes.open({ role: 'vendor', userId: auth.userId }, bookingId, body);
  }

  @Get('disputes/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disputes.get({ role: 'vendor', userId: auth.userId }, id);
  }

  @Post('disputes/:id/evidence')
  @HttpCode(HttpStatus.OK)
  evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EvidenceDto) {
    return this.disputes.addEvidence({ role: 'vendor', userId: auth.userId }, id, body);
  }

  @Post('disputes/:id/note')
  @HttpCode(HttpStatus.OK)
  note(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: NoteDto) {
    return this.disputes.note({ role: 'vendor', userId: auth.userId }, id, body.note, false);
  }
}
