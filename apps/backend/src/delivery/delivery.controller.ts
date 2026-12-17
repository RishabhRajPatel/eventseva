import { Body, CanActivate, Controller, Delete, ExecutionContext, Get, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID,
  Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AppError } from '../common/errors';
import { Db } from '../db/db.service';
import { SignedPhotoDto } from '../media/signed-photo.dto';
import type { AuthContext } from '../auth/token.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import { DeliveryService, RUN_KINDS, RUN_STATUSES } from './delivery.service';

const time = (v: string, field: string) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || !/[zZ]|[+-]\d\d:?\d\d$/.test(v)) throw new AppError('VALIDATION', `${field} needs a date, time and time zone.`, HttpStatus.BAD_REQUEST, { field });
  return d;
};

// ---------- what the apps may send ----------

class ScheduleDto {
  @IsIn(RUN_KINDS) kind: 'delivery' | 'pickup';
  @IsDateString() windowFrom: string;
  @IsDateString() windowTo: string;
  /** Left out, the event's venue address is used. */
  @IsOptional() @IsString() @Length(5, 300) address?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(120) landmark?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsLatitude() lat?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsLongitude() lng?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(80) contactName?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @Matches(/^[6-9][0-9]{9}$/, { message: 'contactPhone must be a 10-digit mobile number' }) contactPhone?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) instructions?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() driverId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() vehicleId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsUUID('4', { each: true }) staffIds?: string[];
}

class UpdateRunDto {
  @IsOptional() @IsDateString() windowFrom?: string;
  @IsOptional() @IsDateString() windowTo?: string;
  @IsOptional() @IsString() @Length(5, 300) address?: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(120) landmark?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsLatitude() lat?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsLongitude() lng?: number | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(80) contactName?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @Matches(/^[6-9][0-9]{9}$/, { message: 'contactPhone must be a 10-digit mobile number' }) contactPhone?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(1000) instructions?: string | null;
  /** null takes the driver off a trip that has not started. */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() driverId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() vehicleId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsUUID('4', { each: true }) staffIds?: string[];
}

class AssignDto {
  @IsUUID() driverId: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() vehicleId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsUUID('4', { each: true }) staffIds?: string[];
}

class LineQtyDto {
  @IsUUID() lineId: string;
  @IsInt() @Min(0) @Max(100_000) qty: number;
  /** Phase E: the condition these units left the yard in, as the driver or vendor saw them. */
  @IsOptional() @IsIn(['new', 'good', 'used', 'needs_repair']) condition?: 'new' | 'good' | 'used' | 'needs_repair';
  @IsOptional() @IsString() @MaxLength(500) defects?: string;
}

class ReturnLineDto {
  @IsUUID() lineId: string;
  @IsInt() @Min(0) @Max(100_000) returned: number;
  @IsInt() @Min(0) @Max(100_000) damaged: number;
  @IsInt() @Min(0) @Max(100_000) missing: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) chargePaise?: number;
}

class DispatchDto {
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => LineQtyDto) lines: LineQtyDto[];
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => SignedPhotoDto) photos?: SignedPhotoDto[];
}

/**
 * Confirming at the gate. `customerCode` is the six digits the customer reads out; it is never
 * returned by any endpoint, only accepted by this one.
 */
class ConfirmDto {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => LineQtyDto) lines?: LineQtyDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) returnLines?: ReturnLineDto[];
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => SignedPhotoDto) photos?: SignedPhotoDto[];
  @IsOptional() @Matches(/^\d{6}$/, { message: 'customerCode must be the 6 digits in the customer app' }) customerCode?: string;
}

class FailDto {
  @IsString() @Length(3, 500) reason: string;
}

class DriverLoginDto {
  @Matches(/^[6-9][0-9]{9}$/, { message: 'phone must be a 10-digit mobile number' }) phone: string;
}

class RunListQuery {
  @IsOptional() @IsIn(RUN_KINDS) kind?: 'delivery' | 'pickup';
  @IsOptional() @IsIn(RUN_STATUSES) status?: (typeof RUN_STATUSES)[number];
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class TaskListQuery {
  /** Finished trips instead of the ones still to do. */
  @IsOptional() @Type(() => Boolean) @IsBoolean() done?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

/**
 * Driver routes are reached from the Partner app's login, like a vendor's — it is the same app and
 * the same phone number — but a driver is not a vendor and gets nowhere near a vendor's routes.
 * What they may touch is decided per run, by the assignment, inside `DeliveryService`.
 */
@Injectable()
export class DriverGuard implements CanActivate {
  constructor(private readonly db: Db) {}

  async canActivate(ctx: ExecutionContext) {
    const auth = ctx.switchToHttp().getRequest().auth as AuthContext;
    if (auth.app !== 'partner') throw new AppError('PARTNER_APP_ONLY', 'Log in from the Partner app to see your deliveries.', HttpStatus.FORBIDDEN);
    const r = await this.db.one(this.db, `SELECT 1 FROM resources WHERE user_id = $1 AND kind = 'driver' AND status = 'active'`, [auth.userId]);
    if (!r) throw new AppError('NOT_A_DRIVER', 'You are not listed as a driver for any vendor.', HttpStatus.FORBIDDEN);
    return true;
  }
}

// ---------- the vendor: planning the day ----------

/** Partner app: scheduling deliveries and pickups, and putting drivers on them. */
@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner')
export class PartnerDeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  /** The vendor's drivers: who can open the app, who is out, and what each has finished. */
  @Get('drivers')
  drivers(@Auth() auth: AuthContext) {
    return this.delivery.drivers(auth.userId);
  }

  /** Lets a driver open the Partner app and see the trips they are given. */
  @Post('drivers/:id/login')
  @HttpCode(HttpStatus.OK)
  setLogin(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: DriverLoginDto) {
    return this.delivery.setDriverLogin(auth.userId, id, body.phone);
  }

  @Delete('drivers/:id/login')
  @HttpCode(HttpStatus.OK)
  clearLogin(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.clearDriverLogin(auth.userId, id);
  }

  @Get('deliveries')
  list(@Auth() auth: AuthContext, @Query() q: RunListQuery) {
    return this.delivery.list(auth.userId, {
      kind: q.kind,
      status: q.status,
      from: q.from ? time(q.from, 'from') : undefined,
      to: q.to ? time(q.to, 'to') : undefined,
      limit: q.limit,
      offset: q.offset,
    });
  }

  @Get('deliveries/:id')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.get(id, { vendorUserId: auth.userId, finished: true });
  }

  @Get('bookings/:id/deliveries')
  forBooking(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.forBooking(id, { vendorUserId: auth.userId });
  }

  @Post('bookings/:id/deliveries')
  schedule(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ScheduleDto) {
    return this.delivery.schedule(auth.userId, id, {
      ...body,
      windowFrom: time(body.windowFrom, 'windowFrom'),
      windowTo: time(body.windowTo, 'windowTo'),
    });
  }

  @Patch('deliveries/:id')
  update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateRunDto) {
    const { windowFrom, windowTo, ...rest } = body;
    return this.delivery.update(auth.userId, id, {
      ...rest,
      ...(windowFrom !== undefined && { windowFrom: time(windowFrom, 'windowFrom') }),
      ...(windowTo !== undefined && { windowTo: time(windowTo, 'windowTo') }),
    });
  }

  @Post('deliveries/:id/driver')
  @HttpCode(HttpStatus.OK)
  assign(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssignDto) {
    return this.delivery.assign(auth.userId, id, body);
  }

  /** Another attempt after a failure; the old run stays on the record as the try that did not work. */
  @Post('deliveries/:id/retry')
  retry(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ScheduleDto) {
    return this.delivery.retry(auth.userId, id, {
      ...body,
      windowFrom: time(body.windowFrom, 'windowFrom'),
      windowTo: time(body.windowTo, 'windowTo'),
    });
  }

  @Delete('deliveries/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.delivery.cancel(auth.userId, id);
  }

  // The vendor can also drive the trip themselves — a tent house owner with one lorry usually does.

  @Post('deliveries/:id/dispatch')
  @HttpCode(HttpStatus.OK)
  dispatch(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: DispatchDto) {
    return this.delivery.dispatch(auth.userId, id, { vendorUserId: auth.userId }, body.lines, body);
  }

  @Post('deliveries/:id/start')
  @HttpCode(HttpStatus.OK)
  start(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.start(auth.userId, id, { vendorUserId: auth.userId });
  }

  @Post('deliveries/:id/confirm')
  @HttpCode(HttpStatus.OK)
  confirm(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ConfirmDto) {
    return this.delivery.complete(auth.userId, id, { vendorUserId: auth.userId }, body);
  }

  @Post('deliveries/:id/fail')
  @HttpCode(HttpStatus.OK)
  fail(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: FailDto) {
    return this.delivery.fail(auth.userId, id, { vendorUserId: auth.userId }, body.reason);
  }
}

// ---------- the driver: today's stops ----------

/**
 * Partner app, driver mode: only the trips this driver is on.
 *
 * Every route resolves the run through the driver's own assignment, so there is no id a driver can
 * guess their way into — a run belonging to someone else answers 404, the same as one that does not
 * exist.
 */
@UseGuards(AuthGuard, DriverGuard)
@Controller('v1/driver')
export class DriverController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get('me')
  me(@Auth() auth: AuthContext) {
    return this.delivery.driverProfile(auth.userId);
  }

  @Get('tasks')
  tasks(@Auth() auth: AuthContext, @Query() q: TaskListQuery) {
    return this.delivery.myTasks(auth.userId, q);
  }

  @Get('tasks/:id')
  task(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.get(id, { driverUserId: auth.userId, finished: true });
  }

  @Post('tasks/:id/dispatch')
  @HttpCode(HttpStatus.OK)
  dispatch(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: DispatchDto) {
    return this.delivery.dispatch(auth.userId, id, { driverUserId: auth.userId }, body.lines, body);
  }

  @Post('tasks/:id/start')
  @HttpCode(HttpStatus.OK)
  start(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.start(auth.userId, id, { driverUserId: auth.userId });
  }

  /**
   * The gate. Five wrong codes already lock a single code out (`handover_codes.attempts`); this
   * stops a phone grinding through freshly-issued ones.
   *
   * On the `gate` throttler, which keys the budget to the logged-in driver rather than to their IP.
   * Keyed by address — as `default` is — a fleet behind one carrier NAT, or two drivers on the same
   * lorry's hotspot, would share twenty confirmations a minute between them, and a driver standing
   * at a customer's gate would be refused because of a delivery somebody else made.
   */
  @Throttle({ gate: { limit: 20, ttl: 60_000 } })
  @Post('tasks/:id/confirm')
  @HttpCode(HttpStatus.OK)
  confirm(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ConfirmDto) {
    return this.delivery.complete(auth.userId, id, { driverUserId: auth.userId }, body);
  }

  @Post('tasks/:id/fail')
  @HttpCode(HttpStatus.OK)
  fail(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: FailDto) {
    return this.delivery.fail(auth.userId, id, { driverUserId: auth.userId }, body.reason);
  }
}

// ---------- the customer: where is my tent? ----------

@UseGuards(AuthGuard)
@Controller('v1/bookings/:id')
export class CustomerDeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  /** When it is coming, who is bringing it, and how to reach them. Not the vendor's roster. */
  @Get('deliveries')
  forBooking(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.delivery.forBooking(id, { customerId: auth.userId });
  }
}
