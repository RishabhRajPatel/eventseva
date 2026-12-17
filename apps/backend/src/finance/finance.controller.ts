// Phase F — the vendor's financial dashboard, over HTTP.
//
// Everything here is scoped by `vendors.user_id = <the caller>`, resolved once per request and put
// into the WHERE clause of every statement. There is no endpoint that takes a vendor id, so there
// is nothing for one vendor to put another vendor's id into. An expense id belonging to somebody
// else matches no row and comes back 404 — the same answer as an id that was never real, because
// telling those two apart tells the caller that the other id exists.
//
// Nothing here accepts a figure the client worked out. Amounts come in only on an expense, where
// the amount *is* the fact being recorded; every revenue, commission, refund and profit number is
// read from the database and never from the request. No endpoint in this file writes to a payment,
// a refund, a payout or a commission due, and none of them touches the payment gateway.
import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { toCsv } from '../admin/csv';
import { AppError } from '../common/errors';
import { Db } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { todayIst } from '../bookings/booking.rules';
import { CloudinaryService, type SignedUpload } from '../media/cloudinary.service';
import { PartnerAppGuard } from '../partner/partner.controller';
import { istRange, RangeQuery } from '../common/date-range';
import {
  EXPENSE_CATEGORIES, ExpenseCategory, FinanceService, MAX_EXPENSE_PAISE, TRANSACTION_KINDS, TransactionKind,
} from './finance.service';

const PAGE_SIZE = 50;
/** Nothing in this business happened before EventSeva existed; a typo in the year is not a date. */
const EARLIEST = '2020-01-01';
const PAYMENT_METHODS = ['cash', 'upi', 'bank', 'card', 'other'] as const;
/** A download is a file somebody opens in Excel, not a database dump. */
const EXPORT_LIMIT = 5000;

class ExpenseQuery extends RangeQuery {
  @IsOptional() @IsIn(EXPENSE_CATEGORIES as readonly string[]) category?: string;
  // Query strings are strings; without this every `?page=2` is a 400.
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class LedgerQuery extends RangeQuery {
  @IsOptional() @IsIn(TRANSACTION_KINDS as readonly string[]) kind?: TransactionKind;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

class ExportQuery extends LedgerQuery {
  @IsOptional() @IsIn(['transactions', 'expenses']) what?: 'transactions' | 'expenses';
}

/** Cloudinary's signed reply for one upload, the same shape damage evidence is attached with. */
class ReceiptDto {
  @IsString() @MaxLength(255) publicId: string;
  @IsInt() @Min(1) version: number;
  @IsString() @Matches(/^[0-9a-f]{40}$/i) signature: string;
}

class ExpenseDto {
  @IsIn(EXPENSE_CATEGORIES as readonly string[]) category: ExpenseCategory;
  @IsInt() @Min(1) @Max(MAX_EXPENSE_PAISE) amountPaise: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'spentOn must look like 2026-11-24' }) spentOn: string;
  @IsOptional() @IsString() @Length(1, 120) payee?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsIn(PAYMENT_METHODS as readonly string[]) paymentMethod?: (typeof PAYMENT_METHODS)[number];
  @IsOptional() @IsUUID() bookingId?: string;
  /** `null` on a PATCH takes the bill off again. */
  @IsOptional() @ValidateNested() @Type(() => ReceiptDto) receipt?: ReceiptDto | null;
}

/** Every field optional: a PATCH changes what it names and leaves the rest alone. */
class UpdateExpenseDto extends ExpenseDto {
  @IsOptional() @IsIn(EXPENSE_CATEGORIES as readonly string[]) declare category: ExpenseCategory;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_EXPENSE_PAISE) declare amountPaise: number;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'spentOn must look like 2026-11-24' }) declare spentOn: string;
}

@UseGuards(AuthGuard, PartnerAppGuard)
@Controller('v1/partner/finance')
export class PartnerFinanceController {
  constructor(
    private readonly db: Db,
    private readonly finance: FinanceService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  private vendor(auth: AuthContext) {
    return this.finance.vendorId(this.db, auth.userId);
  }

  /**
   * A day the money could actually have left on. The future is refused for the same reason the
   * analytics range refuses it — there are no numbers for days that have not happened — and a
   * future-dated cost would sit in a month whose profit is already being shown as final.
   */
  private day(value: string, field: string) {
    if (Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new AppError('VALIDATION', 'That is not a real date.', HttpStatus.BAD_REQUEST, { field });
    if (value > todayIst()) throw new AppError('VALIDATION', 'That day has not happened yet.', HttpStatus.BAD_REQUEST, { field });
    if (value < EARLIEST) throw new AppError('VALIDATION', 'That date is too far back to be right.', HttpStatus.BAD_REQUEST, { field });
    return value;
  }

  /**
   * A receipt has to be a file this vendor really uploaded. `evidencePhotoIds` is the same check
   * damage evidence goes through: the id must sit in the vendor's own folder, contain no `..`, and
   * carry Cloudinary's signature — so neither another vendor's bill nor an id somebody typed can be
   * pinned to a row of this book.
   */
  private receipt(vendorId: string, receipt: SignedUpload | null | undefined) {
    if (receipt === undefined) return undefined;
    if (receipt === null) return null;
    return this.cloudinary.evidencePhotoIds(vendorId, [receipt], 1)[0];
  }

  // ---------------------------------------------------------------- the P&L

  @Get('summary')
  async summary(@Auth() auth: AuthContext, @Query() query: RangeQuery) {
    const vendorId = await this.vendor(auth);
    const { from, to, days } = istRange(query, todayIst());
    return this.finance.summary(vendorId, from, to, days);
  }

  @Get('receivables')
  async receivables(@Auth() auth: AuthContext) {
    return this.finance.receivables(await this.vendor(auth));
  }

  /**
   * What one booking made, after what it cost — the report `vendor_expenses.booking_id` was always
   * being collected for and nothing ever read.
   */
  @Get('bookings/:id/profit')
  async bookingProfit(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.finance.bookingProfit(await this.vendor(auth), id);
  }

  /** STEP 5 — every rupee that moved, newest first, filtered and paged. */
  @Get('transactions')
  async transactions(@Auth() auth: AuthContext, @Query() query: LedgerQuery) {
    const vendorId = await this.vendor(auth);
    const { from, to } = istRange(query, todayIst());
    return this.finance.transactions(vendorId, { from, to, kind: query.kind, page: query.page ?? 1 });
  }

  /**
   * STEP 6 — the books checked against themselves. Read-only by design: a reconciliation that
   * settled what it found would destroy the evidence of how it got there.
   */
  @Get('reconciliation')
  async reconciliation(@Auth() auth: AuthContext) {
    return this.finance.reconciliation(await this.vendor(auth));
  }

  /**
   * STEP 5 — the same numbers as a file.
   *
   * Scoped exactly like every other route here: a vendor may download their own books and there is
   * no parameter through which they could ask for anyone else's. Within a partner account there is
   * only one role — the vendor themselves — so there is no narrower permission to apply; the
   * admin-side exports that *do* have roles live behind `AdminGuard` and are not this route.
   */
  @Get('export')
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="eventseva-finance.csv"')
  @Header('cache-control', 'no-store')
  async export(@Auth() auth: AuthContext, @Query() query: ExportQuery) {
    const vendorId = await this.vendor(auth);
    const { from, to } = istRange(query, todayIst());
    if (query.what === 'expenses') {
      const { items } = await this.finance.listExpenses(vendorId, { from, to, category: undefined, page: 1, pageSize: EXPORT_LIMIT });
      return toCsv(
        ['spentOn', 'category', 'amountPaise', 'paymentMethod', 'payee', 'note', 'bookingId'],
        items as Record<string, unknown>[],
      );
    }
    const rows = await this.finance.ledgerForExport(vendorId, from, to, query.kind, EXPORT_LIMIT);
    return toCsv(['at', 'kind', 'direction', 'amountPaise', 'detail', 'status', 'bookingId', 'reference'], rows as Record<string, unknown>[]);
  }

  // ------------------------------------------------------------ the expense book

  @Get('expenses')
  async expenses(@Auth() auth: AuthContext, @Query() query: ExpenseQuery) {
    const vendorId = await this.vendor(auth);
    const { from, to } = istRange(query, todayIst());
    return this.finance.listExpenses(vendorId, { from, to, category: query.category, page: query.page ?? 1, pageSize: PAGE_SIZE });
  }

  @Post('expenses')
  async addExpense(@Auth() auth: AuthContext, @Body() body: ExpenseDto) {
    const vendorId = await this.vendor(auth);
    const { receipt, ...rest } = body;
    return this.finance.createExpense(vendorId, auth.userId, {
      ...rest,
      spentOn: this.day(body.spentOn, 'spentOn'),
      receiptPhotoId: this.receipt(vendorId, receipt),
    });
  }

  @Patch('expenses/:id')
  async editExpense(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateExpenseDto) {
    const vendorId = await this.vendor(auth);
    const { receipt, ...rest } = body;
    return this.finance.updateExpense(vendorId, auth.userId, id, {
      ...rest,
      ...(body.spentOn !== undefined ? { spentOn: this.day(body.spentOn, 'spentOn') } : {}),
      ...(receipt !== undefined ? { receiptPhotoId: this.receipt(vendorId, receipt) } : {}),
    });
  }

  @Delete('expenses/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeExpense(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.finance.deleteExpense(await this.vendor(auth), auth.userId, id);
  }

  /** What the book has said, in order — including about rows that are no longer in it. */
  @Get('expenses/history')
  async history(@Auth() auth: AuthContext, @Query('expenseId') expenseId?: string) {
    const vendorId = await this.vendor(auth);
    if (expenseId && !/^[0-9a-f-]{36}$/i.test(expenseId)) {
      throw new AppError('VALIDATION', 'That is not an expense id.', HttpStatus.BAD_REQUEST, { field: 'expenseId' });
    }
    return this.finance.expenseHistory(vendorId, expenseId);
  }
}
