// What a customer plans before anyone is booked: a budget and a checklist.
//
// Both hang off an event that already exists, and ownership is never stored twice — every statement
// here reaches the customer through `events.customer_id`, so there is exactly one place that can be
// wrong. A customer who guesses another customer's event id gets the same answer as one who invents
// a uuid: `EVENT_NOT_FOUND`. Nothing distinguishes "not yours" from "not there", because telling
// the two apart is itself a leak.
//
// Money is only ever added up here, never taken from the client. A total the browser computed is a
// number the browser can choose.
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { Auth, AuthGuard } from '../auth/auth.guard';
import type { AuthContext } from '../auth/token.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { SignedPhotoDto } from '../media/signed-photo.dto';

/** Paise, not rupees, like every other amount in this codebase. ₹1 crore is plenty for one line. */
const MAX_PAISE = 1_000_000_000;
const PAGE = 50;

class CategoryDto {
  @IsString() @Length(1, 60) name: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) limitPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
}

class UpdateCategoryDto {
  @IsOptional() @IsString() @Length(1, 60) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) limitPaise?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
}

class ExpenseDto {
  @IsString() @Length(1, 120) title: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) estimatedPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) actualPaise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) paidPaise?: number;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'spentOn must look like 2027-03-10' }) spentOn?: string;
  @IsOptional() @IsUUID() vendorId?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  /**
   * A photo of the slip. `null` takes the existing one off; leaving it out changes nothing.
   *
   * It must be the customer's own upload — the server checks Cloudinary's signed reply against
   * their own folder, so an id copied from somewhere else is refused rather than stored.
   */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @ValidateNested() @Type(() => SignedPhotoDto) receipt?: SignedPhotoDto | null;
}

class UpdateExpenseDto extends ExpenseDto {
  @IsOptional() @IsString() @Length(1, 120) declare title: string;
}

class TaskDto {
  @IsString() @Length(1, 120) title: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dueOn must look like 2027-03-10' }) dueOn?: string;
  @IsOptional() @IsIn(['low', 'normal', 'high']) priority?: 'low' | 'normal' | 'high';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
}

class UpdateTaskDto extends TaskDto {
  @IsOptional() @IsString() @Length(1, 120) declare title: string;
  /** `true` ticks it off, `false` un-ticks it. Left out, the tick is not touched. */
  @IsOptional() @IsIn([true, false]) done?: boolean;
}

class PageQuery {
  // Query strings are strings; without this every `?page=2` is a 400.
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000) page?: number;
}

/**
 * The starting list, offered once when a checklist is empty. Deliberately short and deliberately
 * editable: a list nobody can change is a list people stop reading.
 */
const STARTER_TASKS: Array<{ title: string; category: string; priority: 'low' | 'normal' | 'high' }> = [
  { title: 'Venue tay karein', category: 'venue', priority: 'high' },
  { title: 'Tent aur furniture book karein', category: 'tent', priority: 'high' },
  { title: 'Caterer book karein', category: 'catering', priority: 'high' },
  { title: 'Decoration confirm karein', category: 'decoration', priority: 'normal' },
  { title: 'Guest list final karein', category: 'guests', priority: 'normal' },
  { title: 'Transport arrange karein', category: 'transport', priority: 'low' },
];

@UseGuards(AuthGuard)
@Controller('v1')
export class PlanningController {
  constructor(
    private readonly db: Db,
    private readonly cloudinary: CloudinaryService,
  ) {}

  /**
   * The public id to store for a receipt, or null to clear it.
   *
   * `customerEvidenceIds` is Phase E's check, reused rather than copied: the photo must sit in this
   * customer's own folder and carry Cloudinary's signature for it. One photo, because a receipt is
   * one piece of paper and a second photo of the same slip is a correction.
   */
  private receiptId(userId: string, receipt: SignedPhotoDto | null | undefined): string | null | undefined {
    if (receipt === undefined) return undefined;
    if (receipt === null) return null;
    return this.cloudinary.customerEvidenceIds(userId, [receipt], 1)[0] ?? null;
  }

  /**
   * The event, if it is this customer's. Every endpoint starts here, and the error is the same
   * whether the event belongs to somebody else or does not exist at all.
   */
  private async event(q: Queryable, eventId: string, customerId: string) {
    const row = await this.db.one<{ id: string; budget_paise: number | null; event_date: string }>(
      q,
      `SELECT id, budget_paise, event_date FROM events WHERE id = $1 AND customer_id = $2`,
      [eventId, customerId],
    );
    if (!row) throw new AppError('EVENT_NOT_FOUND', 'This event is not available.', HttpStatus.NOT_FOUND);
    return row;
  }

  /**
   * Keeps one expense line per real booking.
   *
   * Bookings are the truth; these rows are their shadow in the plan. Run inside the budget read so
   * the numbers are right the moment they are looked at, rather than relying on every booking path
   * to remember to call something. `ON CONFLICT` on the partial unique index is what makes a second
   * run harmless — and what makes a cancelled booking's line fall to zero rather than linger.
   */
  private async syncBookings(q: Queryable, eventId: string) {
    await q.query(
      `INSERT INTO event_expenses (event_id, booking_id, vendor_id, title, estimated_paise, actual_paise, paid_paise, spent_on)
       SELECT b.event_id, b.id, b.vendor_id,
              COALESCE(v.business_name, 'Booking'),
              CASE WHEN b.status IN ('cancelled_by_customer', 'cancelled_by_vendor', 'expired', 'rejected') THEN 0 ELSE b.amount_paise END,
              CASE WHEN b.status IN ('cancelled_by_customer', 'cancelled_by_vendor', 'expired', 'rejected') THEN 0 ELSE b.amount_paise END,
              COALESCE((SELECT sum(p.amount_paise) FROM payments p WHERE p.booking_id = b.id AND p.status = 'paid'), 0),
              (b.created_at AT TIME ZONE 'Asia/Kolkata')::date
         FROM bookings b LEFT JOIN vendors v ON v.id = b.vendor_id
        WHERE b.event_id = $1
       ON CONFLICT (booking_id) WHERE booking_id IS NOT NULL DO UPDATE
          SET estimated_paise = EXCLUDED.estimated_paise,
              actual_paise    = EXCLUDED.actual_paise,
              paid_paise      = EXCLUDED.paid_paise,
              title           = EXCLUDED.title,
              updated_at      = now()`,
      [eventId],
    );
  }

  // ---------------------------------------------------------------- budget

  @Get('events/:id/budget')
  async budget(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (client) => {
      const event = await this.event(client, id, auth.userId);
      await this.syncBookings(client, id);

      // One pass for the lines, one for the headings: the totals are folded in SQL so the server
      // never ships a list for the client to add up, and a long plan stays two queries rather than
      // one per category.
      const { rows: categories } = await client.query<{
        id: string; name: string; limitPaise: string | null; sortOrder: number;
        estimated: string; actual: string; paid: string; lines: number;
      }>(
        `SELECT c.id, c.name, c.limit_paise::text AS "limitPaise", c.sort_order AS "sortOrder",
                COALESCE(sum(e.estimated_paise), 0)::text AS estimated,
                COALESCE(sum(e.actual_paise), 0)::text AS actual,
                COALESCE(sum(e.paid_paise), 0)::text AS paid,
                count(e.id)::int AS lines
           FROM event_budget_categories c LEFT JOIN event_expenses e ON e.category_id = c.id
          WHERE c.event_id = $1
          GROUP BY c.id ORDER BY c.sort_order, c.name`,
        [id],
      );

      const totals = await this.db.one<{ estimated: string; actual: string; paid: string; lines: number }>(
        client,
        `SELECT COALESCE(sum(estimated_paise), 0)::text AS estimated,
                COALESCE(sum(actual_paise), 0)::text AS actual,
                COALESCE(sum(paid_paise), 0)::text AS paid,
                count(*)::int AS lines
           FROM event_expenses WHERE event_id = $1`,
        [id],
      );

      const budgetPaise = event.budget_paise ?? null;
      const actual = Number(totals!.actual);
      const estimated = Number(totals!.estimated);
      const paid = Number(totals!.paid);

      return {
        eventId: id,
        budgetPaise,
        estimatedPaise: estimated,
        actualPaise: actual,
        paidPaise: paid,
        /** What is committed but not yet handed over — the number people want in the last week. */
        pendingPaise: Math.max(0, actual - paid),
        /** Null when no total was ever set: "no budget" and "nothing left" are different answers. */
        remainingPaise: budgetPaise === null ? null : budgetPaise - actual,
        overBudget: budgetPaise !== null && actual > budgetPaise,
        lines: totals!.lines,
        categories: categories.map((c) => {
          const limit = c.limitPaise === null ? null : Number(c.limitPaise);
          const spent = Number(c.actual);
          return {
            id: c.id, name: c.name, sortOrder: c.sortOrder, lines: c.lines,
            limitPaise: limit,
            estimatedPaise: Number(c.estimated),
            actualPaise: spent,
            paidPaise: Number(c.paid),
            overBudget: limit !== null && spent > limit,
          };
        }),
      };
    });
  }

  @Post('events/:id/budget/categories')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async addCategory(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: CategoryDto) {
    await this.event(this.db, id, auth.userId);
    const { rows } = await this.db.query(
      `INSERT INTO event_budget_categories (event_id, name, limit_paise, sort_order) VALUES ($1, btrim($2), $3, $4)
       ON CONFLICT (event_id, name) DO NOTHING
       RETURNING id, name, limit_paise::text AS "limitPaise", sort_order AS "sortOrder"`,
      [id, body.name, body.limitPaise ?? null, body.sortOrder ?? 0],
    );
    if (!rows.length) throw new AppError('CATEGORY_EXISTS', 'This heading is already in your budget.', HttpStatus.CONFLICT);
    return rows[0];
  }

  @Patch('budget/categories/:categoryId')
  async editCategory(@Auth() auth: AuthContext, @Param('categoryId', ParseUUIDPipe) categoryId: string, @Body() body: UpdateCategoryDto) {
    const { rows } = await this.db.query(
      `UPDATE event_budget_categories c
          SET name = COALESCE(btrim($3::text), c.name),
              limit_paise = CASE WHEN $4::boolean THEN $5::bigint ELSE c.limit_paise END,
              sort_order = COALESCE($6::int, c.sort_order)
        FROM events ev
        WHERE c.id = $1 AND c.event_id = ev.id AND ev.customer_id = $2
       RETURNING c.id, c.name, c.limit_paise::text AS "limitPaise", c.sort_order AS "sortOrder"`,
      [categoryId, auth.userId, body.name ?? null, body.limitPaise !== undefined, body.limitPaise ?? null, body.sortOrder ?? null],
    );
    if (!rows.length) throw new AppError('CATEGORY_NOT_FOUND', 'This heading is not available.', HttpStatus.NOT_FOUND);
    return rows[0];
  }

  /** Removing a heading keeps its lines — they fall back to "uncategorised" rather than vanishing. */
  @Delete('budget/categories/:categoryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeCategory(@Auth() auth: AuthContext, @Param('categoryId', ParseUUIDPipe) categoryId: string) {
    const { rowCount } = await this.db.query(
      `DELETE FROM event_budget_categories c USING events ev
        WHERE c.id = $1 AND c.event_id = ev.id AND ev.customer_id = $2`,
      [categoryId, auth.userId],
    );
    if (!rowCount) throw new AppError('CATEGORY_NOT_FOUND', 'This heading is not available.', HttpStatus.NOT_FOUND);
  }

  // ---------------------------------------------------------------- expenses

  @Get('events/:id/expenses')
  async expenses(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    await this.event(this.db, id, auth.userId);
    const page = query.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT e.id, e.title, e.category_id AS "categoryId", c.name AS "categoryName",
              e.estimated_paise::text AS "estimatedPaise", e.actual_paise::text AS "actualPaise", e.paid_paise::text AS "paidPaise",
              to_char(e.spent_on, 'YYYY-MM-DD') AS "spentOn", e.vendor_id AS "vendorId", e.booking_id AS "bookingId", e.note,
              e.receipt_photo_id AS "receiptPhotoId"
         FROM event_expenses e LEFT JOIN event_budget_categories c ON c.id = e.category_id
        WHERE e.event_id = $1
        ORDER BY e.created_at DESC LIMIT $2 OFFSET $3`,
      [id, PAGE + 1, (page - 1) * PAGE],
    );
    const items = rows.slice(0, PAGE).map((r) => ({
      ...r,
      estimatedPaise: Number(r.estimatedPaise), actualPaise: Number(r.actualPaise), paidPaise: Number(r.paidPaise),
      /** A booking's shadow: the app shows it, and does not offer an edit pencil. */
      fromBooking: r.bookingId !== null,
    }));
    return { items, page, hasMore: rows.length > PAGE };
  }

  @Post('events/:id/expenses')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async addExpense(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: ExpenseDto) {
    return this.db.tx(async (client) => {
      await this.event(client, id, auth.userId);
      await this.checkCategory(client, id, body.categoryId);
      this.checkMoney(body);
      const { rows } = await client.query(
        `INSERT INTO event_expenses (event_id, category_id, title, estimated_paise, actual_paise, paid_paise, spent_on, vendor_id, note, receipt_photo_id)
         VALUES ($1, $2, btrim($3), $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, title, category_id AS "categoryId", estimated_paise::text AS "estimatedPaise",
                   actual_paise::text AS "actualPaise", paid_paise::text AS "paidPaise",
                   to_char(spent_on, 'YYYY-MM-DD') AS "spentOn", vendor_id AS "vendorId", note,
                   receipt_photo_id AS "receiptPhotoId"`,
        [id, body.categoryId ?? null, body.title, body.estimatedPaise ?? 0, body.actualPaise ?? 0, body.paidPaise ?? 0,
          body.spentOn ?? null, body.vendorId ?? null, body.note ?? null, this.receiptId(auth.userId, body.receipt) ?? null],
      );
      return rows[0];
    });
  }

  @Patch('expenses/:expenseId')
  async editExpense(@Auth() auth: AuthContext, @Param('expenseId', ParseUUIDPipe) expenseId: string, @Body() body: UpdateExpenseDto) {
    return this.db.tx(async (client) => {
      const owned = await this.db.one<{ event_id: string; booking_id: string | null; estimated_paise: string; actual_paise: string; paid_paise: string }>(
        client,
        `SELECT e.event_id, e.booking_id, e.estimated_paise, e.actual_paise, e.paid_paise
           FROM event_expenses e JOIN events ev ON ev.id = e.event_id
          WHERE e.id = $1 AND ev.customer_id = $2 FOR UPDATE OF e`,
        [expenseId, auth.userId],
      );
      if (!owned) throw new AppError('EXPENSE_NOT_FOUND', 'This expense is not available.', HttpStatus.NOT_FOUND);
      // A booking's own money is maintained from the booking. Letting it be edited here would make
      // the plan disagree with the booking, and the plan would be the one that is wrong.
      if (owned.booking_id && (body.estimatedPaise !== undefined || body.actualPaise !== undefined || body.paidPaise !== undefined)) {
        throw new AppError('EXPENSE_FROM_BOOKING', 'This line follows a real booking, so its amounts cannot be edited here.', HttpStatus.CONFLICT);
      }
      await this.checkCategory(client, owned.event_id, body.categoryId);
      this.checkMoney({
        estimatedPaise: body.estimatedPaise ?? Number(owned.estimated_paise),
        actualPaise: body.actualPaise ?? Number(owned.actual_paise),
        paidPaise: body.paidPaise ?? Number(owned.paid_paise),
      });
      const { rows } = await client.query(
        `UPDATE event_expenses SET
            title = COALESCE(btrim($2::text), title),
            category_id = CASE WHEN $3::boolean THEN $4::uuid ELSE category_id END,
            estimated_paise = COALESCE($5::bigint, estimated_paise),
            actual_paise = COALESCE($6::bigint, actual_paise),
            paid_paise = COALESCE($7::bigint, paid_paise),
            spent_on = CASE WHEN $8::boolean THEN $9::date ELSE spent_on END,
            note = CASE WHEN $10::boolean THEN $11::text ELSE note END,
            receipt_photo_id = CASE WHEN $12::boolean THEN $13::text ELSE receipt_photo_id END,
            updated_at = now()
          WHERE id = $1
         RETURNING id, title, category_id AS "categoryId", estimated_paise::text AS "estimatedPaise",
                   actual_paise::text AS "actualPaise", paid_paise::text AS "paidPaise",
                   to_char(spent_on, 'YYYY-MM-DD') AS "spentOn", note, receipt_photo_id AS "receiptPhotoId"`,
        [expenseId, body.title ?? null, body.categoryId !== undefined, body.categoryId ?? null,
          body.estimatedPaise ?? null, body.actualPaise ?? null, body.paidPaise ?? null,
          body.spentOn !== undefined, body.spentOn ?? null, body.note !== undefined, body.note ?? null,
          body.receipt !== undefined, this.receiptId(auth.userId, body.receipt) ?? null],
      );
      return rows[0];
    });
  }

  @Delete('expenses/:expenseId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeExpense(@Auth() auth: AuthContext, @Param('expenseId', ParseUUIDPipe) expenseId: string) {
    const { rowCount } = await this.db.query(
      `DELETE FROM event_expenses e USING events ev
        WHERE e.id = $1 AND e.event_id = ev.id AND ev.customer_id = $2 AND e.booking_id IS NULL`,
      [expenseId, auth.userId],
    );
    // A booking's line is not the customer's to delete: it goes when the booking does.
    if (!rowCount) throw new AppError('EXPENSE_NOT_FOUND', 'This expense is not available.', HttpStatus.NOT_FOUND);
  }

  private async checkCategory(q: Queryable, eventId: string, categoryId?: string) {
    if (!categoryId) return;
    const found = await this.db.one(q, `SELECT 1 FROM event_budget_categories WHERE id = $1 AND event_id = $2`, [categoryId, eventId]);
    if (!found) throw new AppError('CATEGORY_NOT_FOUND', 'That heading is not in this budget.', HttpStatus.BAD_REQUEST, { field: 'categoryId' });
  }

  /** Paying more than the thing costs is a typo every time. The database agrees; this says it kindly. */
  private checkMoney(m: { estimatedPaise?: number; actualPaise?: number; paidPaise?: number }) {
    const ceiling = Math.max(m.actualPaise ?? 0, m.estimatedPaise ?? 0);
    if ((m.paidPaise ?? 0) > ceiling) {
      throw new AppError('PAID_TOO_MUCH', 'Paid cannot be more than the amount.', HttpStatus.BAD_REQUEST, { field: 'paidPaise' });
    }
  }

  // ---------------------------------------------------------------- checklist

  @Get('events/:id/checklist')
  async checklist(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.event(this.db, id, auth.userId);
    const { rows } = await this.db.query(
      `SELECT id, title, category, to_char(due_on, 'YYYY-MM-DD') AS "dueOn", priority, note, sort_order AS "sortOrder",
              done_at IS NOT NULL AS done, done_at AS "doneAt",
              (done_at IS NULL AND due_on IS NOT NULL AND due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS overdue
         FROM event_tasks WHERE event_id = $1
        ORDER BY done_at IS NOT NULL, due_on NULLS LAST, sort_order, created_at`,
      [id],
    );
    const done = rows.filter((r) => r.done).length;
    return {
      items: rows,
      total: rows.length,
      done,
      pending: rows.length - done,
      overdue: rows.filter((r) => r.overdue).length,
      /** The app offers the starter list only when there is nothing at all to lose. */
      canSeedStarter: rows.length === 0,
    };
  }

  /** The starting list, once. Refused when anything is already there, so nothing is ever overwritten. */
  @Post('events/:id/checklist/starter')
  async seedStarter(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(async (client) => {
      const event = await this.event(client, id, auth.userId);
      const existing = await this.db.one<{ n: number }>(client, `SELECT count(*)::int AS n FROM event_tasks WHERE event_id = $1`, [id]);
      if (existing!.n > 0) throw new AppError('CHECKLIST_NOT_EMPTY', 'Your checklist already has tasks.', HttpStatus.CONFLICT);
      // Due a week before the event, which is when these actually have to be settled.
      for (const [i, t] of STARTER_TASKS.entries()) {
        await client.query(
          `INSERT INTO event_tasks (event_id, title, category, priority, due_on, sort_order)
           VALUES ($1, $2, $3, $4, ($5::date - interval '7 days')::date, $6)`,
          [id, t.title, t.category, t.priority, event.event_date, i],
        );
      }
      return { added: STARTER_TASKS.length };
    });
  }

  @Post('events/:id/tasks')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async addTask(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: TaskDto) {
    await this.event(this.db, id, auth.userId);
    const { rows } = await this.db.query(
      `INSERT INTO event_tasks (event_id, title, category, due_on, priority, note, sort_order)
       VALUES ($1, btrim($2), $3, $4, $5, $6, $7)
       RETURNING id, title, category, to_char(due_on, 'YYYY-MM-DD') AS "dueOn", priority, note,
                 sort_order AS "sortOrder", done_at IS NOT NULL AS done`,
      [id, body.title, body.category ?? null, body.dueOn ?? null, body.priority ?? 'normal', body.note ?? null, body.sortOrder ?? 0],
    );
    return rows[0];
  }

  @Patch('tasks/:taskId')
  async editTask(@Auth() auth: AuthContext, @Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: UpdateTaskDto) {
    const { rows } = await this.db.query(
      `UPDATE event_tasks t SET
          title = COALESCE(btrim($3::text), t.title),
          category = CASE WHEN $4::boolean THEN $5::text ELSE t.category END,
          due_on = CASE WHEN $6::boolean THEN $7::date ELSE t.due_on END,
          priority = COALESCE($8::text, t.priority),
          note = CASE WHEN $9::boolean THEN $10::text ELSE t.note END,
          sort_order = COALESCE($11::int, t.sort_order),
          -- Ticking twice must not move the timestamp: the first tick is when it was done.
          done_at = CASE WHEN $12::boolean IS NULL THEN t.done_at
                         WHEN $12::boolean THEN COALESCE(t.done_at, now())
                         ELSE NULL END,
          updated_at = now()
        FROM events ev
        WHERE t.id = $1 AND t.event_id = ev.id AND ev.customer_id = $2
       RETURNING t.id, t.title, t.category, to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn", t.priority, t.note,
                 t.sort_order AS "sortOrder", t.done_at IS NOT NULL AS done, t.done_at AS "doneAt"`,
      [taskId, auth.userId, body.title ?? null, body.category !== undefined, body.category ?? null,
        body.dueOn !== undefined, body.dueOn ?? null, body.priority ?? null, body.note !== undefined, body.note ?? null,
        body.sortOrder ?? null, body.done ?? null],
    );
    if (!rows.length) throw new AppError('TASK_NOT_FOUND', 'This task is not available.', HttpStatus.NOT_FOUND);
    return rows[0];
  }

  @Delete('tasks/:taskId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeTask(@Auth() auth: AuthContext, @Param('taskId', ParseUUIDPipe) taskId: string) {
    const { rowCount } = await this.db.query(
      `DELETE FROM event_tasks t USING events ev WHERE t.id = $1 AND t.event_id = ev.id AND ev.customer_id = $2`,
      [taskId, auth.userId],
    );
    if (!rowCount) throw new AppError('TASK_NOT_FOUND', 'This task is not available.', HttpStatus.NOT_FOUND);
  }
}
