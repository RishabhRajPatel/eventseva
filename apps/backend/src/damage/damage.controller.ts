import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { SignedPhotoDto } from '../media/signed-photo.dto';
import type { AuthContext } from '../auth/token.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import {
  CONDITIONS, DAMAGE_CATEGORIES, DamageService, REPAIR_STATUSES, REPORT_KINDS, REPORT_STATUSES, RESPONSIBLE_PARTIES,
  type DamageCategory, type RepairStatus, type ReportStatus, type ResponsibleParty,
} from './damage.service';

const PAISE = 100_000_000;

/** What the escalation queue holds: asked for by somebody, not yet decided by anybody. */
const ADMIN_QUEUE: ReportStatus[] = ['escalated', 'under_review'];

class OpenReportDto {
  @IsUUID() lineId: string;
  @IsIn(REPORT_KINDS) kind: 'damage' | 'missing';
  @IsInt() @Min(1) @Max(100_000) qty: number;
  @IsIn(DAMAGE_CATEGORIES) category: DamageCategory;
  @IsString() @Length(3, 2000) description: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(CONDITIONS) conditionBefore?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(CONDITIONS) conditionAfter?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(PAISE) estimatedCostPaise?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => SignedPhotoDto) photos?: SignedPhotoDto[];
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

class UpdateReportDto {
  @IsOptional() @IsString() @Length(3, 2000) description?: string;
  @IsOptional() @IsIn(DAMAGE_CATEGORIES) category?: DamageCategory;
  @IsOptional() @IsInt() @Min(0) @Max(PAISE) estimatedCostPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(PAISE) actualCostPaise?: number;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(CONDITIONS) conditionBefore?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsIn(CONDITIONS) conditionAfter?: string | null;
}

class EvidenceDto {
  @IsOptional() @IsIn(['before', 'after', 'support']) role?: 'before' | 'after' | 'support';
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => SignedPhotoDto) photos?: SignedPhotoDto[];
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

class CommentDto {
  @IsString() @Length(1, 2000) note: string;
}

class RespondDto {
  @IsIn(['accept', 'dispute']) decision: 'accept' | 'dispute';
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

class RepairDto {
  @IsIn(REPAIR_STATUSES) status: RepairStatus;
  @IsOptional() @IsInt() @Min(0) @Max(PAISE) expensePaise?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ResolveDto {
  @IsIn(RESPONSIBLE_PARTIES) responsibleParty: ResponsibleParty;
  @IsString() @Length(3, 2000) resolution: string;
  @IsOptional() @IsInt() @Min(0) @Max(PAISE) actualCostPaise?: number;
}

class ChargeDto {
  @IsOptional() @IsInt() @Min(1) @Max(PAISE) amountPaise?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ReportListQuery {
  @IsOptional() @IsIn(REPORT_STATUSES) status?: ReportStatus;
  @IsOptional() @Type(() => Boolean) open?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class EscalateDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

// ---------- the vendor ----------

/** Partner app: opening damage and missing-item reports, repairing, and settling them. */
@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner')
export class PartnerDamageController {
  constructor(private readonly damage: DamageService) {}

  @Get('damage-reports')
  list(@Auth() auth: AuthContext, @Query() q: ReportListQuery) {
    return this.damage.list({ vendorUserId: auth.userId }, q);
  }

  @Get('damage-reports/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.damage.get(id, { vendorUserId: auth.userId });
  }

  @Get('bookings/:id/damage-reports')
  forBooking(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.damage.forBooking(id, { vendorUserId: auth.userId });
  }

  @Post('bookings/:id/damage-reports')
  open(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: OpenReportDto) {
    return this.damage.open(auth.userId, id, body);
  }

  @Patch('damage-reports/:id')
  update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateReportDto) {
    return this.damage.update(auth.userId, id, body);
  }

  @Post('damage-reports/:id/evidence')
  @HttpCode(HttpStatus.OK)
  evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EvidenceDto) {
    return this.damage.addEvidenceFrom({ vendorUserId: auth.userId, userId: auth.userId, role: 'vendor' }, id, body);
  }

  @Post('damage-reports/:id/comment')
  @HttpCode(HttpStatus.OK)
  comment(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: CommentDto) {
    return this.damage.comment({ vendorUserId: auth.userId, userId: auth.userId, role: 'vendor' }, id, body.note);
  }

  @Post('damage-reports/:id/repair')
  @HttpCode(HttpStatus.OK)
  repair(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RepairDto) {
    return this.damage.setRepair(auth.userId, id, body);
  }

  /** Raises the charge for this report on the booking. Proposed, never debited — see the service. */
  @Post('damage-reports/:id/charge')
  charge(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ChargeDto) {
    return this.damage.raiseCharge(auth.userId, id, body);
  }

  @Post('damage-reports/:id/resolve')
  @HttpCode(HttpStatus.OK)
  resolve(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ResolveDto) {
    return this.damage.resolve({ vendorUserId: auth.userId, userId: auth.userId, role: 'vendor' }, id, body);
  }

  @Post('damage-reports/:id/escalate')
  @HttpCode(HttpStatus.OK)
  escalate(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EscalateDto) {
    return this.damage.escalate({ vendorUserId: auth.userId, userId: auth.userId, role: 'vendor' }, id, body.note);
  }

  @Post('damage-reports/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  withdraw(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EscalateDto) {
    return this.damage.withdraw(auth.userId, id, body.note);
  }
}

// ---------- the customer ----------

/**
 * Customer app: the reports raised against their own booking.
 *
 * Every route is scoped by the booking's `customer_id`, so there is no report id a customer can
 * guess their way into — somebody else's answers 404, the same as one that does not exist.
 */
@UseGuards(AuthGuard)
@Controller('v1/bookings/:bookingId')
export class CustomerDamageController {
  constructor(private readonly damage: DamageService) {}

  @Get('damage-reports')
  forBooking(@Auth() auth: AuthContext, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.damage.forBooking(bookingId, { customerId: auth.userId });
  }

  @Get('damage-reports/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.damage.get(id, { customerId: auth.userId });
  }

  /** The customer's own photos, from their own folder. */
  @Post('damage-reports/:id/evidence')
  @HttpCode(HttpStatus.OK)
  evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EvidenceDto) {
    return this.damage.addEvidenceFrom({ customerId: auth.userId, userId: auth.userId, role: 'customer' }, id, body);
  }

  @Post('damage-reports/:id/comment')
  @HttpCode(HttpStatus.OK)
  comment(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: CommentDto) {
    return this.damage.comment({ customerId: auth.userId, userId: auth.userId, role: 'customer' }, id, body.note);
  }

  @Post('damage-reports/:id/respond')
  @HttpCode(HttpStatus.OK)
  respond(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: RespondDto) {
    return this.damage.respond(auth.userId, id, body.decision, body.note);
  }

  @Post('damage-reports/:id/escalate')
  @HttpCode(HttpStatus.OK)
  escalate(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EscalateDto) {
    return this.damage.escalate({ customerId: auth.userId, userId: auth.userId, role: 'customer' }, id, body.note);
  }
}

// ---------- the admin ----------

/**
 * The escalation queue: reports the two parties could not settle between them.
 *
 * `AdminGuard` alone, as every other admin controller does. This one stacked `AuthGuard` in front
 * of it, and `AuthGuard` authenticates a *customer or partner* token — so it rejected every admin
 * token with a 401 before `AdminGuard` ever ran, and the whole queue was unreachable. Nothing
 * caught it: the service had tests, and no test had ever called these routes over HTTP with an
 * admin token.
 */
@UseGuards(AdminGuard)
@Controller('v1/admin/damage-reports')
export class AdminDamageController {
  constructor(private readonly damage: DamageService) {}

  /**
   * The queue. With no `?status=`, it is everything waiting on the team — escalated and
   * under_review together — because a report somebody has started on has not left the queue, it
   * has only changed how it should be read.
   */
  @Get()
  @AdminRoles('support', 'finance', 'super')
  list(@Query() q: ReportListQuery) {
    return this.damage.list({}, q.status ? q : { ...q, statuses: ADMIN_QUEUE });
  }

  @Get(':id')
  @AdminRoles('support', 'finance', 'super')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.damage.get(id, {});
  }

  @Post(':id/comment')
  @AdminRoles('support', 'finance', 'super')
  @HttpCode(HttpStatus.OK)
  comment(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: CommentDto) {
    return this.damage.comment({ userId: admin.adminId, role: 'admin' }, id, body.note);
  }

  /** Takes it up: escalated → under_review. Not a decision; nothing moves. */
  @Post(':id/review')
  @AdminRoles('support', 'finance', 'super')
  @HttpCode(HttpStatus.OK)
  review(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: EscalateDto) {
    return this.damage.takeUp(admin.adminId, id, body.note);
  }

  /** Decides it: who is answerable, why, and the charge follows from that rather than the reverse. */
  @Post(':id/decide')
  @AdminRoles('support', 'finance', 'super')
  @HttpCode(HttpStatus.OK)
  decide(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ResolveDto) {
    return this.damage.resolve({ userId: admin.adminId, role: 'admin' }, id, body);
  }
}
