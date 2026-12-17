// Phase H, Module 5 — announcements over HTTP, plus the recipient's own switch.
//
// ## Who may announce
//
// `super` only, and nothing else in Phase H is restricted that tightly. The reasoning: a broadcast
// is the one action in the panel that reaches every customer or every vendor at once, cannot be
// taken back once it has gone, and arrives carrying the platform's name. Support handles one
// person's problem; finance handles one booking's money; this is neither.
//
// Sending also requires a fresh 2FA code — the same step-up the panel asks for before a refund or
// a bank-account change — because an unattended admin session should not be able to message the
// whole platform.
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Length, Min } from 'class-validator';
import { Admin, AdminContext, AdminGuard, AdminRoles } from '../admin/admin-auth';
import { StepUp } from '../admin/admin-2fa';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { Db } from '../db/db.service';
import { BROADCAST_STATUSES, BroadcastsService, type Audience, type BroadcastStatus } from './broadcasts.service';

const AUDIENCES = ['customers', 'vendors'] as const;

class CreateBroadcastDto {
  @IsString() @Length(3, 80) titleEn: string;
  @IsString() @Length(3, 80) titleHi: string;
  @IsString() @Length(3, 500) bodyEn: string;
  @IsString() @Length(3, 500) bodyHi: string;
  @IsIn(AUDIENCES as readonly string[]) audience: Audience;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) cityIds?: number[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) categoryIds?: number[];
  @IsOptional() @IsDateString() scheduledAt?: string | null;
}

class UpdateBroadcastDto {
  @IsOptional() @IsString() @Length(3, 80) titleEn?: string;
  @IsOptional() @IsString() @Length(3, 80) titleHi?: string;
  @IsOptional() @IsString() @Length(3, 500) bodyEn?: string;
  @IsOptional() @IsString() @Length(3, 500) bodyHi?: string;
  @IsOptional() @IsIn(AUDIENCES as readonly string[]) audience?: Audience;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) cityIds?: number[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) categoryIds?: number[];
  @IsOptional() @IsDateString() scheduledAt?: string | null;
}

class ListQuery {
  @IsOptional() @IsIn(BROADCAST_STATUSES as readonly string[]) status?: BroadcastStatus;
  @IsOptional() @IsIn(AUDIENCES as readonly string[]) audience?: Audience;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}

@UseGuards(AdminGuard)
@AdminRoles('super')
@Controller('v1/admin/broadcasts')
export class AdminBroadcastsController {
  constructor(private readonly broadcasts: BroadcastsService) {}

  @Get()
  list(@Query() q: ListQuery) {
    return this.broadcasts.list(q);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.broadcasts.get(id);
  }

  /** Who this would reach, what each language will see, and who it will miss and why. */
  @Get(':id/preview')
  preview(@Param('id', ParseUUIDPipe) id: string) {
    return this.broadcasts.preview(id);
  }

  /** Delivery results. "Pushed" means the push left this server; see the service for why. */
  @Get(':id/recipients')
  recipients(@Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) {
    return this.broadcasts.recipients(id, q.page ?? 1);
  }

  @Post()
  create(@Admin() admin: AdminContext, @Body() body: CreateBroadcastDto) {
    return this.broadcasts.create(admin.adminId, body);
  }

  @Patch(':id')
  update(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateBroadcastDto) {
    return this.broadcasts.update(admin.adminId, id, body);
  }

  /**
   * Sends it. Step-up: a fresh 2FA code, because this is the one button in the panel that cannot
   * be undone and reaches everybody.
   */
  @StepUp()
  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  send(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.broadcasts.send(admin.adminId, id);
  }

  @Delete(':id')
  cancel(@Admin() admin: AdminContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.broadcasts.cancel(admin.adminId, id);
  }
}

class PreferencesDto {
  @IsBoolean() announcements: boolean;
}

/**
 * The other half of consent: the person's own switch, in their own app.
 *
 * A setting an admin can see but the person cannot change is not a preference, it is a note. This
 * route is what makes `announcements_opt_out` mean something — and it covers announcements only,
 * which is why it is named for them. Turning it off does not stop a booking confirmation, and the
 * response says so in the field name rather than in a help article.
 */
@UseGuards(AuthGuard)
@Controller('v1/me/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly db: Db) {}

  @Get()
  async get(@Auth() auth: AuthContext) {
    const row = await this.db.one(this.db, 'SELECT announcements_opt_out FROM users WHERE id = $1', [auth.userId]);
    return {
      announcements: !row?.announcements_opt_out,
      /** Stated rather than implied: these keep arriving either way. */
      alwaysOn: ['bookings', 'payments', 'handover', 'delivery', 'refunds'],
    };
  }

  @Patch()
  async set(@Auth() auth: AuthContext, @Body() body: PreferencesDto) {
    await this.db.query('UPDATE users SET announcements_opt_out = $2 WHERE id = $1', [auth.userId, !body.announcements]);
    return { announcements: body.announcements };
  }
}
