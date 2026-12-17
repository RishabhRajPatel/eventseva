// Phase F — the vendor's standing costs, over HTTP.
//
// Scoped exactly like the rest of the finance surface: the vendor is resolved from the caller's own
// user id and goes into the WHERE clause of every statement. There is no route here that takes a
// vendor id, so there is nothing for one vendor to put another's into, and a schedule belonging to
// somebody else matches no row and answers 404 — the same answer an id that was never real gets.
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Db } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import { EXPENSE_CATEGORIES, ExpenseCategory, MAX_EXPENSE_PAISE } from './finance.service';
import { RecurringExpensesService } from './recurring.service';

const PAYMENT_METHODS = ['cash', 'upi', 'bank', 'card', 'other'] as const;

class RecurringDto {
  @IsIn(EXPENSE_CATEGORIES as readonly string[]) category: ExpenseCategory;
  @IsInt() @Min(1) @Max(MAX_EXPENSE_PAISE) amountPaise: number;
  /** Clamped to a short month by the service: the 31st falls on the 28th in February. */
  @IsInt() @Min(1) @Max(31) dayOfMonth: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'startsOn must look like 2026-12-01' }) startsOn: string;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'endsOn must look like 2027-12-01' }) endsOn?: string | null;
  @IsOptional() @IsString() @Length(1, 120) payee?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsIn(PAYMENT_METHODS as readonly string[]) paymentMethod?: (typeof PAYMENT_METHODS)[number];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** Every field optional: a PATCH changes what it names and leaves the rest alone. */
class UpdateRecurringDto extends RecurringDto {
  @IsOptional() @IsIn(EXPENSE_CATEGORIES as readonly string[]) declare category: ExpenseCategory;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_EXPENSE_PAISE) declare amountPaise: number;
  @IsOptional() @IsInt() @Min(1) @Max(31) declare dayOfMonth: number;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'startsOn must look like 2026-12-01' }) declare startsOn: string;
}

@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner/finance/recurring')
export class RecurringExpensesController {
  constructor(
    private readonly db: Db,
    private readonly recurring: RecurringExpensesService,
  ) {}

  private vendor(auth: AuthContext) {
    return this.recurring.vendorId(this.db, auth.userId);
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    return this.recurring.list(await this.vendor(auth));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @Body() body: RecurringDto) {
    return this.recurring.create(await this.vendor(auth), auth.userId, body);
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateRecurringDto) {
    return this.recurring.update(await this.vendor(auth), id, body);
  }

  /**
   * Stops it. Deliberately not a delete: the rows it has already written stay in the book, and the
   * schedule stays as the explanation of what they were.
   */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async stop(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.stop(await this.vendor(auth), id);
  }
}
