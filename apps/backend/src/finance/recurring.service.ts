// Phase F — costs that come round every month, written down once.
//
// The gap Phase F recorded was four words long: "godown rent is typed in every month". A vendor
// with a shed, a loan instalment and a phone bill types the same three rows twelve times a year,
// and the month they forget is the month their profit is wrong in the flattering direction.
//
// **This holds the instruction, not a second kind of expense.** A schedule says ₹8,000 of rent on
// the 5th; the sweep writes an ordinary `vendor_expenses` row from it. The P&L, the ledger, the
// export and the append-only history therefore need no changes and cannot tell a scheduled cost from
// a typed one — which is the point. A recurring expense is not a different kind of money.
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { todayIst } from '../bookings/booking.rules';
import { EXPENSE_CATEGORIES, MAX_EXPENSE_PAISE, type ExpenseCategory } from './finance.service';

const PAYMENT_METHODS = ['cash', 'upi', 'bank', 'card', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Far above any real vendor's standing costs, and low enough that a bug cannot fill the book. */
const MAX_SCHEDULES = 50;
/** How many months back a newly-run sweep will catch up. See `due` for why this is bounded. */
const CATCH_UP_MONTHS = 3;

export interface RecurringInput {
  category: ExpenseCategory;
  amountPaise: number;
  dayOfMonth: number;
  payee?: string | null;
  note?: string | null;
  paymentMethod?: PaymentMethod;
  startsOn: string;
  endsOn?: string | null;
  isActive?: boolean;
}

const COLUMNS = `id, category, amount_paise AS "amountPaise", day_of_month AS "dayOfMonth", payee, note,
  payment_method AS "paymentMethod", to_char(starts_on, 'YYYY-MM-DD') AS "startsOn",
  to_char(ends_on, 'YYYY-MM-DD') AS "endsOn", is_active AS "isActive",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const bad = (code: string, message: string, details?: Record<string, unknown>, status = HttpStatus.BAD_REQUEST) =>
  new AppError(code, message, status, details);

/**
 * The day a monthly schedule falls on in one particular month, clamped to the month's length.
 *
 * The 31st of February does not exist. Skipping those months would drop a rent four times a year;
 * clamping puts it on the 28th, which is what a landlord and a vendor both already mean by "the
 * last day of the month".
 */
export function dueDay(year: number, month1: number, dayOfMonth: number): string {
  const lastDay = new Date(Date.UTC(year, month1, 0)).getUTCDate();
  const day = Math.min(dayOfMonth, lastDay);
  return `${year}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The months a sweep running on `today` should consider, newest last. */
export function monthsToCheck(today: string, howMany = CATCH_UP_MONTHS): Array<{ year: number; month1: number }> {
  const [y, m] = today.split('-').map(Number);
  const out: Array<{ year: number; month1: number }> = [];
  for (let back = howMany - 1; back >= 0; back -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    out.push({ year: d.getUTCFullYear(), month1: d.getUTCMonth() + 1 });
  }
  return out;
}

@Injectable()
export class RecurringExpensesService {
  private readonly logger = new Logger(RecurringExpensesService.name);

  constructor(private readonly db: Db) {}

  // ------------------------------------------------------------------ the vendor's schedules

  async list(vendorId: string) {
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS},
              (SELECT count(*)::int FROM vendor_expenses e WHERE e.recurring_id = r.id) AS "writtenCount",
              (SELECT to_char(max(e.spent_on), 'YYYY-MM-DD') FROM vendor_expenses e WHERE e.recurring_id = r.id) AS "lastWrittenOn"
         FROM vendor_recurring_expenses r
        WHERE r.vendor_id = $1
        ORDER BY r.is_active DESC, r.day_of_month, r.created_at`,
      [vendorId],
    );
    return { items: rows };
  }

  private check(input: Partial<RecurringInput>) {
    if (input.amountPaise !== undefined && (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0 || input.amountPaise > MAX_EXPENSE_PAISE)) {
      throw bad('VALIDATION', 'That amount is not a cost.', { field: 'amountPaise' });
    }
    if (input.dayOfMonth !== undefined && (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth < 1 || input.dayOfMonth > 31)) {
      throw bad('VALIDATION', 'Pick a day from 1 to 31.', { field: 'dayOfMonth' });
    }
    if (input.category !== undefined && !(EXPENSE_CATEGORIES as readonly string[]).includes(input.category)) {
      throw bad('VALIDATION', 'That is not one of the categories.', { field: 'category' });
    }
    if (input.endsOn && input.startsOn && input.endsOn < input.startsOn) {
      throw bad('VALIDATION', 'The end must be on or after the start.', { field: 'endsOn' });
    }
  }

  async create(vendorId: string, userId: string, input: RecurringInput) {
    this.check(input);
    return this.db.tx(async (client) => {
      const n = await this.db.one<{ n: number }>(
        client, 'SELECT count(*)::int AS n FROM vendor_recurring_expenses WHERE vendor_id = $1 AND is_active', [vendorId],
      );
      if (n!.n >= MAX_SCHEDULES) throw bad('LIMIT_REACHED', `You can keep up to ${MAX_SCHEDULES} repeating costs.`);
      return this.db.one(
        client,
        `INSERT INTO vendor_recurring_expenses
           (vendor_id, category, amount_paise, day_of_month, payee, note, payment_method, starts_on, ends_on, is_active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${COLUMNS}`,
        [vendorId, input.category, input.amountPaise, input.dayOfMonth, input.payee?.trim() || null, input.note?.trim() || null,
          input.paymentMethod ?? 'cash', input.startsOn, input.endsOn ?? null, input.isActive ?? true, userId],
      );
    });
  }

  /**
   * Changing a schedule changes what happens *next*, never what already happened.
   *
   * The rows it has already written are ordinary expenses in a book the vendor may correct one at
   * a time; rewriting them from here would reach back into months whose profit has been read, and
   * a cost that changes after the fact is the thing an append-only history exists to prevent.
   */
  async update(vendorId: string, id: string, patch: Partial<RecurringInput>) {
    this.check(patch);
    const sets: string[] = [];
    const args: unknown[] = [id, vendorId];
    const set = (col: string, value: unknown) => { args.push(value); sets.push(`${col} = $${args.length}`); };
    if (patch.category !== undefined) set('category', patch.category);
    if (patch.amountPaise !== undefined) set('amount_paise', patch.amountPaise);
    if (patch.dayOfMonth !== undefined) set('day_of_month', patch.dayOfMonth);
    if (patch.payee !== undefined) set('payee', patch.payee?.trim() || null);
    if (patch.note !== undefined) set('note', patch.note?.trim() || null);
    if (patch.paymentMethod !== undefined) set('payment_method', patch.paymentMethod);
    if (patch.startsOn !== undefined) set('starts_on', patch.startsOn);
    if (patch.endsOn !== undefined) set('ends_on', patch.endsOn);
    if (patch.isActive !== undefined) set('is_active', patch.isActive);
    if (!sets.length) throw bad('VALIDATION', 'Nothing to change.');

    /**
     * The period is checked against the row as it will stand, not against the patch alone.
     *
     * `check` can only compare two fields that are both in the patch, and a PATCH naming `endsOn`
     * by itself is the ordinary way to stop a schedule in March. Against a start the patch never
     * mentioned, that ends before it begins — and the only thing that noticed was the table's own
     * CHECK, which arrives as a 500 for what is a correctable typo. Read under the row's lock so
     * the start cannot move between the check and the write.
     */
    return this.db.tx(async (client) => {
      const current = await this.db.one<{ startsOn: string }>(
        client,
        `SELECT to_char(starts_on, 'YYYY-MM-DD') AS "startsOn" FROM vendor_recurring_expenses
          WHERE id = $1 AND vendor_id = $2 FOR UPDATE`,
        [id, vendorId],
      );
      if (!current) throw bad('NOT_FOUND', 'That repeating cost is not available.', undefined, HttpStatus.NOT_FOUND);
      const endsOn = patch.endsOn ?? null;
      if (endsOn && endsOn < (patch.startsOn ?? current.startsOn)) {
        throw bad('VALIDATION', 'The end must be on or after the start.', { field: 'endsOn' });
      }

      return this.db.one(
        client,
        `UPDATE vendor_recurring_expenses SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $1 AND vendor_id = $2 RETURNING ${COLUMNS}`,
        args,
      );
    });
  }

  /**
   * Stopping one leaves everything it has written where it is.
   *
   * `ON DELETE SET NULL` on `vendor_expenses.recurring_id` means a deleted schedule turns its rows
   * into ordinary typed costs rather than taking a year of rent out of the books — but deleting is
   * still the wrong verb for "we gave the shed up in March", so this deactivates and the row stays
   * as the explanation of what those expenses were.
   */
  async stop(vendorId: string, id: string) {
    const row = await this.db.one(
      this.db,
      // `GREATEST`, because a schedule that starts next month can be stopped today: ending it on
      // today's date would put the end before the start, which the table refuses — and a schedule
      // called off before it ever ran ends where it was going to begin, having written nothing.
      `UPDATE vendor_recurring_expenses
          SET is_active = false, ends_on = COALESCE(ends_on, GREATEST(starts_on, $3::date)), updated_at = now()
        WHERE id = $1 AND vendor_id = $2 RETURNING ${COLUMNS}`,
      [id, vendorId, todayIst()],
    );
    if (!row) throw bad('NOT_FOUND', 'That repeating cost is not available.', undefined, HttpStatus.NOT_FOUND);
    return row;
  }

  // ------------------------------------------------------------------ the sweep

  /**
   * Writes the expense rows that have fallen due, and returns how many.
   *
   * Three rules, each of which could have gone the other way:
   *
   *   * **It never writes the future.** A month's row appears only once that month's day has
   *     arrived. Writing a year ahead would put costs that have not happened into a profit figure
   *     somebody is reading today.
   *   * **A missed month is caught up, within reason.** If nothing ran for three weeks the rows
   *     still appear, dated by when they were *due* rather than when the sweep noticed. The window
   *     is three months: beyond that, silently filling in a quarter of back-dated rent would move
   *     profit figures a vendor has already acted on.
   *   * **Once per month, enforced.** The unique index on (recurring_id, month) is what makes that
   *     true — two sweeps at once, or one retried after a crash, converge on a single January rent
   *     because the second insert is refused by the database rather than by a race.
   */
  async writeDue(now = new Date()): Promise<number> {
    const today = todayIst(now);
    const { rows: schedules } = await this.db.query<{
      id: string; vendor_id: string; category: string; amount_paise: number; day_of_month: number;
      payee: string | null; note: string | null; payment_method: string; starts_on: string; ends_on: string | null;
      created_by: string;
    }>(
      `SELECT id, vendor_id, category, amount_paise, day_of_month, payee, note, payment_method,
              to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, created_by
         FROM vendor_recurring_expenses
        WHERE is_active AND starts_on <= $1::date AND (ends_on IS NULL OR ends_on >= starts_on)`,
      [today],
    );

    let written = 0;
    for (const s of schedules) {
      for (const { year, month1 } of monthsToCheck(today)) {
        const due = dueDay(year, month1, s.day_of_month);
        // Not yet, before it started, or after it stopped.
        if (due > today || due < s.starts_on || (s.ends_on && due > s.ends_on)) continue;
        try {
          const row = await this.db.tx(async (client) => {
            const e = await this.db.one<{ id: string }>(
              client,
              `INSERT INTO vendor_expenses
                 (vendor_id, category, amount_paise, spent_on, payee, note, payment_method, recurring_id, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               ON CONFLICT DO NOTHING
               RETURNING id`,
              [s.vendor_id, s.category, s.amount_paise, due, s.payee, s.note, s.payment_method, s.id, s.created_by],
            );
            // The book's history is the same for a scheduled cost as for a typed one: a row that
            // appeared without an entry in the history would be money nobody could account for.
            if (e) {
              await client.query(
                `INSERT INTO vendor_expense_events (expense_id, vendor_id, event, actor_id, data) VALUES ($1, $2, 'recorded', $3, $4)`,
                [e.id, s.vendor_id, s.created_by, { recurringId: s.id, spentOn: due, amountPaise: s.amount_paise, category: s.category }],
              );
            }
            return e;
          });
          if (row) written += 1;
        } catch (err) {
          // One vendor's bad schedule must not stop every other vendor's rent being written.
          this.logger.error(`recurring expense ${s.id} for ${due} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return written;
  }

  /** The caller's vendor, or the same 404 everyone else's id would get. */
  async vendorId(q: Queryable, userId: string) {
    const v = await this.db.one<{ id: string }>(q, 'SELECT id FROM vendors WHERE user_id = $1', [userId]);
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'Create your business profile first.', HttpStatus.NOT_FOUND);
    return v.id;
  }
}
