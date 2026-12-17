// Phase F — what a vendor earned, what actually reached them, what it cost, and what is still owed.
//
// ---------------------------------------------------------------------------------------------
// THE CALCULATION RULES, stated once, because two reports that disagree are worse than one that is
// wrong and a profit figure nobody can explain is worth nothing.
//
// There are **two bases here and they are never mixed inside one number.**
//
//   * **Booked** (accrual) — the value of work done, keyed on the **event day** (`bookings.day`).
//     Same basis as `/v1/partner/earnings`, and deliberately not that of `/v1/partner/analytics`,
//     which keys on the day a booking was *taken* because it measures a sales funnel. A booking
//     taken in October for a December wedding is October's enquiry and December's income.
//
//   * **Collected** (cash) — money that actually arrived, keyed on the day it arrived: the day the
//     gateway captured a payment, the day the vendor recorded cash in hand, the day a refund went
//     out. **A payment that is `created` or `failed` is not collected and never counts as revenue.**
//
// Spending is keyed on the day it left: `spent_on` for what the vendor typed in, the day a repair
// was finished or a promotion was paid for, for the two that are derived. A P&L that dated costs by
// the job they belonged to would need the job finished before the diesel could be counted.
//
// What is **not** income, in any basis:
//
//   * **GST** — collected for the government. Revenue is `amount_paise − tax_paise`; the tax is
//     reported on its own under `held`.
//   * **A security deposit** — the customer's money, held and given back. Captured deposits are
//     reported under `held` and are in no revenue, captured or booked. STEP 4's "do not treat
//     refundable payment amounts as final profit" is this line.
//   * **A coupon discount** — EventSeva's, not the vendor's: `coupons` says in as many words that
//     it lowers the advance paid online and never the payout. So it is not a cost to the vendor —
//     and because the payout is computed on the full `advance_paise`, the vendor *does* receive it.
//     It is reported as `couponFundedPaise`, separately from what the customer paid.
//   * **An extra charge nobody agreed to** — `booking_charges` counts only `accepted` / `resolved`.
//     `bookings.charges_paise` is not used: it holds only the part kept out of a deposit, so a
//     charge paid any other way would be invisible and one kept from a deposit counted twice.
//   * **A refund** — `bookings.refund_paise` against booked revenue; `refunds` (excluding
//     `deposit_return`, which was never income to lose) against collected.
//
// `estimatedOperatingProfit` is on the **booked** basis and says so in its name: the work of the
// window, less what it cost to do. `capturedRevenue` sits beside it so the difference between
// earned and received is a number on the screen rather than a guess.
//
// Every aggregate is `::bigint`. `::int` is what the per-booking code uses, but int4 tops out at
// 2,147,483,647 paise — ₹2.14 crore — which a year of a busy tent house passes, and the failure
// mode is a 500 rather than a wrong number. `Db` parses int8 back to a JS number, exact well beyond
// any sum of paise. Nothing here is ever a float.
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { addDays, istInstants } from '../common/date-range';

/** The two statuses that are money, the same pair the earnings page and the dashboard count. */
const EARNING = `b.status IN ('confirmed', 'completed')`;
/** A booking that will never be money: the customer's, the vendor's, or the clock's doing. */
const LOST = `b.status IN ('cancelled_by_customer', 'cancelled_by_vendor', 'rejected', 'expired')`;
/** Price money. A deposit is the customer's and is counted apart from all of it. */
const PRICE_TYPES = `('advance', 'final')`;

/** What a vendor may file a cost under. Mirrored in the partner app's i18n. */
export const EXPENSE_CATEGORIES = [
  'staff', 'delivery', 'transport', 'fuel', 'rent', 'utilities', 'purchase',
  'repair', 'maintenance', 'marketing', 'food', 'packaging', 'tax', 'other',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/**
 * Costs the vendor cannot type in because they are already recorded elsewhere, and are derived at
 * read time so they can never drift from the rows they come from. They appear beside the typed-in
 * categories so the breakdown adds up to the total, and are marked `derived` so the app knows not
 * to offer an edit button.
 */
export const DERIVED_CATEGORIES = ['commission', 'damage_repair', 'promotion'] as const;

export const MAX_EXPENSE_PAISE = 100_000_000;
export const TRANSACTIONS_PAGE = 50;

/** Every line the ledger can carry, and which way the money went. */
export const TRANSACTION_KINDS = [
  'payment', 'cash', 'refund', 'payout', 'charge', 'commission', 'expense', 'promotion',
] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export interface ExpenseInput {
  category: ExpenseCategory;
  amountPaise: number;
  spentOn: string;
  payee?: string | null;
  note?: string | null;
  paymentMethod?: 'cash' | 'upi' | 'bank' | 'card' | 'other';
  bookingId?: string | null;
  receiptPhotoId?: string | null;
}

const EXPENSE_COLUMNS = `id, category, amount_paise AS "amountPaise", spent_on AS "spentOn", payee, note,
  payment_method AS "paymentMethod", booking_id AS "bookingId", receipt_photo_id AS "receiptPhotoId",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const sumOf = <T>(rows: T[], pick: (r: T) => number | string) => rows.reduce((s, r) => s + Number(pick(r)), 0);

/** A row that belongs to one India day. Everything below is grouped this way and rolled up in JS. */
interface Daily {
  day: string;
}

/** Monday of the week `day` falls in, as the key a weekly row is reported under. */
function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  // getUTCDay(): Sunday is 0, so Sunday belongs to the week that started six days earlier.
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, so a day nobody worked is a zero rather than a gap. */
function daysBetweenInclusive(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

@Injectable()
export class FinanceService {
  constructor(private readonly db: Db) {}

  /** The caller's vendor, or the same 404 everyone else's id would get. */
  async vendorId(q: Queryable, userId: string) {
    const v = await this.db.one<{ id: string }>(q, 'SELECT id FROM vendors WHERE user_id = $1', [userId]);
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'Create your business profile first.', HttpStatus.NOT_FOUND);
    return v.id;
  }

  // ------------------------------------------------------------------ the P&L

  /**
   * Nine queries, none of them a scan, each grouped by the India day the money belongs to.
   *
   * Daily, weekly and monthly are rolled up from those same rows in JS rather than asked for three
   * times, which is why the chart and the headline can never disagree: there is one set of numbers
   * and three ways of adding it up.
   */
  async summary(vendorId: string, from: string, to: string, days: number) {
    const [start, end] = istInstants(from, to);
    const byDay = [vendorId, from, to];
    const byInstant = [vendorId, start, end];
    /** A timestamp column as the India day it fell on. */
    const istDay = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
    /** Sargable: a function on the column would put every index out of reach. */
    const within = (col: string) => `${col} >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND ${col} < $3::timestamp AT TIME ZONE 'Asia/Kolkata'`;

    // 1. The bookings themselves, on the event day. Booked basis.
    const booked = await this.db.query<Daily & {
      earning: number; cancelled: number; confirmed: number; completed: number;
      gross: number; lost: number; tax: number; deposit: number; refunded: number; commission: number;
    }>(
      `SELECT to_char(b.day, 'YYYY-MM-DD') AS day,
              count(*) FILTER (WHERE ${EARNING})::int AS earning,
              count(*) FILTER (WHERE ${LOST})::int AS cancelled,
              count(*) FILTER (WHERE b.status = 'confirmed')::int AS confirmed,
              count(*) FILTER (WHERE b.status = 'completed')::int AS completed,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS gross,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${LOST}), 0)::bigint AS lost,
              COALESCE(sum(b.tax_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS tax,
              COALESCE(sum(b.deposit_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS deposit,
              COALESCE(sum(b.refund_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS refunded,
              COALESCE(sum(b.commission_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS commission
         FROM bookings b
        WHERE b.vendor_id = $1 AND b.day BETWEEN $2 AND $3
        GROUP BY 1`,
      byDay,
    );

    // 2. Extra charges somebody agreed to, dated by the booking they belong to. Booked basis.
    const charges = await this.db.query<Daily & { amount: number }>(
      `SELECT to_char(b.day, 'YYYY-MM-DD') AS day, COALESCE(sum(c.amount_paise), 0)::bigint AS amount
         FROM booking_charges c JOIN bookings b ON b.id = c.booking_id
        WHERE b.vendor_id = $1 AND ${EARNING} AND b.day BETWEEN $2 AND $3
          AND c.status IN ('accepted', 'resolved')
        GROUP BY 1`,
      byDay,
    );

    // 3. What the vendor typed in.
    const typed = await this.db.query<Daily & { category: string; amount: number; n: number }>(
      `SELECT to_char(spent_on, 'YYYY-MM-DD') AS day, category, sum(amount_paise)::bigint AS amount, count(*)::int AS n
         FROM vendor_expenses
        WHERE vendor_id = $1 AND spent_on BETWEEN $2 AND $3
        GROUP BY 1, 2`,
      byDay,
    );

    // 4. Repairs finished in the window, at what they actually cost (Phase E).
    const repairs = await this.db.query<Daily & { amount: number; n: number }>(
      `SELECT to_char(${istDay('repaired_at')}, 'YYYY-MM-DD') AS day,
              COALESCE(sum(actual_cost_paise), 0)::bigint AS amount, count(*)::int AS n
         FROM damage_reports
        WHERE vendor_id = $1 AND repair_status = 'repaired' AND ${within('repaired_at')}
        GROUP BY 1`,
      byInstant,
    );

    // 5. Promotion actually paid for; a free admin grant costs nothing and `status = 'paid'` drops it.
    const promos = await this.db.query<Daily & { amount: number; n: number }>(
      `SELECT to_char(${istDay('paid_at')}, 'YYYY-MM-DD') AS day,
              COALESCE(sum(amount_paise), 0)::bigint AS amount, count(*)::int AS n
         FROM featured_purchases
        WHERE vendor_id = $1 AND status = 'paid' AND ${within('paid_at')}
        GROUP BY 1`,
      byInstant,
    );

    /**
     * 6. Money the gateway actually captured, on the day it captured it. **Collected basis.**
     *
     * `status = 'paid'` is the whole point: an order that was created and never paid, and one that
     * failed, are not revenue. Deposits are counted apart — they are the customer's money.
     *
     * `couponFunded` is EventSeva's share of a captured advance. The customer paid less; the vendor
     * is still paid on the full `advance_paise`, so leaving it out would understate what reached
     * them. It is reported separately rather than folded into what the customer paid.
     */
    const captured = await this.db.query<Daily & { online: number; deposits: number; coupon: number }>(
      `SELECT to_char(${istDay('p.paid_at')}, 'YYYY-MM-DD') AS day,
              COALESCE(sum(p.amount_paise) FILTER (WHERE p.type IN ${PRICE_TYPES}), 0)::bigint AS online,
              COALESCE(sum(p.amount_paise) FILTER (WHERE p.type = 'deposit'), 0)::bigint AS deposits,
              COALESCE(sum(b.discount_paise) FILTER (WHERE p.type = 'advance'), 0)::bigint AS coupon
         FROM payments p JOIN bookings b ON b.id = p.booking_id
        WHERE b.vendor_id = $1 AND p.status = 'paid' AND p.type <> 'refund' AND ${within('p.paid_at')}
        GROUP BY 1`,
      byInstant,
    );

    // 7. Cash the vendor took in hand, and gave back, on the day they recorded it.
    const cash = await this.db.query<Daily & { taken: number; given: number }>(
      `SELECT to_char(${istDay('cr.created_at')}, 'YYYY-MM-DD') AS day,
              COALESCE(sum(cr.amount_paise) FILTER (WHERE cr.kind IN ('advance', 'balance')), 0)::bigint AS taken,
              COALESCE(sum(cr.amount_paise) FILTER (WHERE cr.kind IN ('refund', 'deposit_return')), 0)::bigint AS given
         FROM cash_receipts cr JOIN bookings b ON b.id = cr.booking_id
        WHERE b.vendor_id = $1 AND ${within('cr.created_at')}
        GROUP BY 1`,
      byInstant,
    );

    /**
     * 8. Refunds on their way out or gone. A `deposit_return` is not a loss of income — it is the
     * customer's own money going home — so it is counted apart from the rest.
     */
    const refundsOut = await this.db.query<Daily & { sent: number; pending: number; deposits: number }>(
      `SELECT to_char(${istDay('r.created_at')}, 'YYYY-MM-DD') AS day,
              COALESCE(sum(r.amount_paise) FILTER (WHERE r.reason <> 'deposit_return' AND r.status IN ('sent', 'processed')), 0)::bigint AS sent,
              COALESCE(sum(r.amount_paise) FILTER (WHERE r.reason <> 'deposit_return' AND r.status IN ('pending', 'sending', 'failed')), 0)::bigint AS pending,
              COALESCE(sum(r.amount_paise) FILTER (WHERE r.reason = 'deposit_return'), 0)::bigint AS deposits
         FROM refunds r JOIN bookings b ON b.id = r.booking_id
        WHERE b.vendor_id = $1 AND ${within('r.created_at')}
        GROUP BY 1`,
      byInstant,
    );

    // 9. What EventSeva still owes. Not a window: "what am I waiting for" is a question about now.
    const payable = await this.db.one<{ amount: number; n: number }>(
      this.db,
      `SELECT COALESCE(sum(amount_paise), 0)::bigint AS amount, count(*)::int AS n
         FROM payouts WHERE vendor_id = $1 AND status IN ('scheduled', 'processing', 'held', 'failed')`,
      [vendorId],
    );

    // ---------------------------------------------------------------- totals

    const grossValuePaise = sumOf(booked.rows, (r) => r.gross);
    const taxPaise = sumOf(booked.rows, (r) => r.tax);
    const extraChargesPaise = sumOf(charges.rows, (r) => r.amount);
    const bookedRefundsPaise = sumOf(booked.rows, (r) => r.refunded);
    const serviceRevenuePaise = grossValuePaise - taxPaise;
    const netRevenuePaise = serviceRevenuePaise + extraChargesPaise - bookedRefundsPaise;

    const onlinePaise = sumOf(captured.rows, (r) => r.online);
    const cashPaise = sumOf(cash.rows, (r) => r.taken);
    const couponFundedPaise = sumOf(captured.rows, (r) => r.coupon);
    const capturedPaise = onlinePaise + cashPaise + couponFundedPaise;
    const refundedPaise = sumOf(refundsOut.rows, (r) => r.sent) + sumOf(cash.rows, (r) => r.given);
    const refundsPendingPaise = sumOf(refundsOut.rows, (r) => r.pending);

    const commissionPaise = sumOf(booked.rows, (r) => r.commission);
    const repairPaise = sumOf(repairs.rows, (r) => r.amount);
    const promotionPaise = sumOf(promos.rows, (r) => r.amount);
    const recordedPaise = sumOf(typed.rows, (r) => r.amount);
    const totalExpensesPaise = commissionPaise + repairPaise + promotionPaise + recordedPaise;

    const netProfitPaise = netRevenuePaise - totalExpensesPaise;

    // The breakdown adds up to `totalPaise`: everything typed in, plus the three derived costs.
    const byCategory = [
      ...Object.values(
        typed.rows.reduce<Record<string, { category: string; amountPaise: number; count: number; derived: boolean }>>((acc, r) => {
          const row = (acc[r.category] ??= { category: r.category, amountPaise: 0, count: 0, derived: false });
          row.amountPaise += Number(r.amount);
          row.count += r.n;
          return acc;
        }, {}),
      ),
      { category: 'commission', amountPaise: commissionPaise, count: sumOf(booked.rows, (r) => r.earning), derived: true },
      { category: 'damage_repair', amountPaise: repairPaise, count: sumOf(repairs.rows, (r) => r.n), derived: true },
      { category: 'promotion', amountPaise: promotionPaise, count: sumOf(promos.rows, (r) => r.n), derived: true },
    ]
      .filter((c) => c.amountPaise > 0)
      .sort((a, b) => b.amountPaise - a.amountPaise);

    // ------------------------------------------------- daily, weekly, monthly

    const at = <T extends Daily>(rows: T[], day: string, pick: (r: T) => number | string) =>
      rows.filter((r) => r.day === day).reduce((s, r) => s + Number(pick(r)), 0);

    const daily = daysBetweenInclusive(from, to).map((day) => {
      const bookedValue = at(booked.rows, day, (r) => r.gross) - at(booked.rows, day, (r) => r.tax)
        + at(charges.rows, day, (r) => r.amount) - at(booked.rows, day, (r) => r.refunded);
      const collected = at(captured.rows, day, (r) => r.online) + at(cash.rows, day, (r) => r.taken)
        + at(captured.rows, day, (r) => r.coupon) - at(refundsOut.rows, day, (r) => r.sent) - at(cash.rows, day, (r) => r.given);
      const spent = at(booked.rows, day, (r) => r.commission) + at(repairs.rows, day, (r) => r.amount)
        + at(promos.rows, day, (r) => r.amount) + at(typed.rows, day, (r) => r.amount);
      return {
        day,
        bookings: at(booked.rows, day, (r) => r.earning),
        bookedPaise: bookedValue,
        collectedPaise: collected,
        expensesPaise: spent,
        profitPaise: bookedValue - spent,
      };
    });

    /** Weeks and months are the same rows added up differently; nothing is queried twice. */
    const rollUp = (key: (day: string) => string) =>
      Object.values(
        daily.reduce<Record<string, (typeof daily)[number] & { period: string }>>((acc, d) => {
          const period = key(d.day);
          const row = (acc[period] ??= { ...d, period, bookings: 0, bookedPaise: 0, collectedPaise: 0, expensesPaise: 0, profitPaise: 0 });
          row.bookings += d.bookings;
          row.bookedPaise += d.bookedPaise;
          row.collectedPaise += d.collectedPaise;
          row.expensesPaise += d.expensesPaise;
          row.profitPaise += d.profitPaise;
          return acc;
        }, {}),
      )
        .map(({ day: _day, ...rest }) => rest)
        .sort((a, b) => a.period.localeCompare(b.period));

    return {
      from,
      to,
      days,
      /** Booking money is dated by the day the work was done. See the file header. */
      basis: 'event_day' as const,

      /** STEP 2 — the value of what was booked, whether or not every rupee of it has arrived. */
      booked: {
        bookings: sumOf(booked.rows, (r) => r.earning),
        confirmed: sumOf(booked.rows, (r) => r.confirmed),
        completed: sumOf(booked.rows, (r) => r.completed),
        cancelled: sumOf(booked.rows, (r) => r.cancelled),
        grossValuePaise,
        /** What cancelled, rejected and expired bookings would have been worth. Never income. */
        cancelledValuePaise: sumOf(booked.rows, (r) => r.lost),
        taxPaise,
        depositPaise: sumOf(booked.rows, (r) => r.deposit),
      },

      /** STEP 2 — money that actually moved, on the day it moved. Nothing pending is in here. */
      collected: {
        onlinePaise,
        cashPaise,
        /** EventSeva's share of a captured advance: the customer paid less, the vendor did not. */
        couponFundedPaise,
        capturedPaise,
        refundedPaise,
        /** Queued or being sent — out of the vendor's hands, not yet out of the customer's. */
        refundsPendingPaise,
        netCollectedPaise: capturedPaise - refundedPaise,
        /**
         * Deposit money that moved **in this window**: captured, less the deposit returns sent in
         * it. Refundable, in no revenue figure, and a window figure rather than a running balance —
         * so it can be negative in a window that returned more than it took. The standing total of
         * what is being held is `held.depositsPaise`, on the booked basis.
         */
        depositsHeldPaise: sumOf(captured.rows, (r) => r.deposits) - sumOf(refundsOut.rows, (r) => r.deposits),
      },

      /** The booked view of income, which is what the profit below is computed from. */
      income: {
        bookings: sumOf(booked.rows, (r) => r.earning),
        serviceRevenuePaise,
        extraChargesPaise,
        refundsPaise: bookedRefundsPaise,
        netRevenuePaise,
      },

      expenses: {
        commissionPaise,
        repairPaise,
        promotionPaise,
        recordedPaise,
        totalPaise: totalExpensesPaise,
        byCategory,
      },

      /** STEP 4 — the metrics side by side, each on the basis its name says. */
      profit: {
        grossBookingValuePaise: grossValuePaise,
        /** What the gateway and the cash box actually took in this window. */
        capturedRevenuePaise: capturedPaise,
        refundsPaise: refundedPaise,
        /** Owed by EventSeva right now — not a window figure, and not yet in the bank. */
        vendorPayablePaise: Number(payable!.amount),
        commissionPaise,
        businessExpensesPaise: repairPaise + promotionPaise + recordedPaise,
        /** Booked revenue less every cost of the window. "Estimated" is not a hedge: see the header. */
        estimatedOperatingProfitPaise: netProfitPaise,
        netProfitPaise,
        /** Profit as a share of what came in; null rather than 0 when there is nothing to divide by. */
        marginPercent: percent(netProfitPaise, netRevenuePaise),
      },

      /**
       * Money in the vendor's hands that is not theirs. Kept out of revenue and profit entirely,
       * and shown so a bank balance makes sense next to a smaller profit figure.
       */
      held: {
        taxCollectedPaise: taxPaise,
        depositsPaise: sumOf(booked.rows, (r) => r.deposit),
      },

      series: { daily, weekly: rollUp(weekOf), monthly: rollUp((d) => d.slice(0, 7)) },
      /** Kept for the chart that reads it; the same rows as `series.monthly`. */
      monthly: rollUp((d) => d.slice(0, 7)).map((m) => ({
        month: m.period, revenuePaise: m.bookedPaise, expensesPaise: m.expensesPaise, profitPaise: m.profitPaise,
      })),
    };
  }

  // ------------------------------------------------------- what is still owed

  /**
   * Not a date range: "who still owes me" is a question about now. Both directions are answered —
   * a vendor owed ₹40,000 who also owes ₹6,000 in commission is better served by seeing the two
   * together than by a page that only flatters them.
   */
  async receivables(vendorId: string) {
    const payouts = await this.db.query<{ status: string; n: number; amount: number; next: string | null }>(
      `SELECT status, count(*)::int AS n, sum(amount_paise)::bigint AS amount, min(release_after) AS next
         FROM payouts WHERE vendor_id = $1 AND status IN ('scheduled', 'processing', 'held', 'failed')
        GROUP BY status`,
      [vendorId],
    );

    const outstanding = await this.db.query(this.outstandingSql('ORDER BY day DESC LIMIT 100'), [vendorId]);

    const dues = await this.db.one<{ n: number; amount: number }>(
      this.db,
      `SELECT count(*)::int AS n, COALESCE(sum(remaining_paise), 0)::bigint AS amount
         FROM commission_dues WHERE vendor_id = $1 AND status = 'open'`,
      [vendorId],
    );

    // Money claimed from a customer that nobody has agreed to yet. Deliberately kept out of every
    // income figure — a proposed charge is an opinion — and shown here because it is worth chasing.
    const unagreed = await this.db.one<{ n: number; amount: number }>(
      this.db,
      `SELECT count(*)::int AS n, COALESCE(sum(c.amount_paise), 0)::bigint AS amount
         FROM booking_charges c JOIN bookings b ON b.id = c.booking_id
        WHERE b.vendor_id = $1 AND c.status IN ('proposed', 'disputed')`,
      [vendorId],
    );

    const refunding = await this.db.one<{ n: number; amount: number }>(
      this.db,
      `SELECT count(*)::int AS n, COALESCE(sum(r.amount_paise), 0)::bigint AS amount
         FROM refunds r JOIN bookings b ON b.id = r.booking_id
        WHERE b.vendor_id = $1 AND r.status IN ('pending', 'sending')`,
      [vendorId],
    );

    const payoutRow = (status: string) => payouts.rows.find((r) => r.status === status);

    return {
      payouts: {
        totalPaise: sumOf(payouts.rows, (r) => r.amount),
        scheduledPaise: Number(payoutRow('scheduled')?.amount ?? 0),
        processingPaise: Number(payoutRow('processing')?.amount ?? 0),
        /** Held or failed: these need somebody to look at them, so they are not lumped in above. */
        heldPaise: Number(payoutRow('held')?.amount ?? 0),
        failedPaise: Number(payoutRow('failed')?.amount ?? 0),
        count: payouts.rows.reduce((s, r) => s + r.n, 0),
        nextReleaseAt: payoutRow('scheduled')?.next ?? null,
      },
      fromCustomers: {
        totalPaise: sumOf(outstanding.rows, (r) => r.outstandingPaise),
        count: outstanding.rows.length,
        items: outstanding.rows.map((r) => ({ ...r, outstandingPaise: Number(r.outstandingPaise) })),
      },
      /** Owed *by* the vendor: commission on cash bookings, taken from their next payouts. */
      commissionDue: { amountPaise: Number(dues!.amount), count: dues!.n },
      /** Claimed but not agreed — neither income nor a receivable, but worth seeing. */
      unagreedCharges: { amountPaise: Number(unagreed!.amount), count: unagreed!.n },
      refundsInFlight: { amountPaise: Number(refunding!.amount), count: refunding!.n },
    };
  }

  /**
   * What a customer has not paid yet, per booking, worked out from what was actually received —
   * not from `amount − advance`, which assumes the balance is always still outstanding and a
   * booking paid in full in advance is not.
   *
   * Three cases, because the app genuinely collects money three ways and one formula would be
   * wrong for two of them:
   *
   *  * **cash** — every rupee taken in hand is a `cash_receipts` row, so what is left is the price
   *    less what was recorded. True at any status.
   *  * **engine bookings paid online** (rental, transport) — the balance and the deposit are
   *    payable in the app, so `payments` knows. The coupon is subtracted here and only here,
   *    because online is the only place one can be used and EventSeva pays it.
   *  * **slot bookings paid online** — `startPayment` refuses a balance on these: the advance goes
   *    through the gateway and the rest is handed over at the event, recorded nowhere. Counted
   *    while the booking is still `confirmed`, as money to collect on the day; dropped once the
   *    sweep marks it `completed`, because the event has happened and nothing here can know it was
   *    not paid. Showing it forever would make the vendor chase money they are holding.
   *
   * Deposits are in none of them. An uncollected deposit is money owed *and* money owed back.
   */
  private outstandingSql(tail: string) {
    return `WITH due AS (
         SELECT b.id, b.day, b.pay_mode AS "payMode", b.status, e.title AS "eventTitle",
                COALESCE(s.title, p.title) AS "itemTitle",
                CASE WHEN b.pay_mode = 'cash' THEN 'cash'
                     WHEN b.booking_type = 'slot' THEN 'collect_at_event'
                     ELSE 'balance_due' END AS kind,
                CASE WHEN b.pay_mode = 'cash'
                     THEN b.amount_paise - COALESCE((SELECT sum(cr.amount_paise) FROM cash_receipts cr
                                                      WHERE cr.booking_id = b.id AND cr.kind IN ('advance', 'balance')), 0)
                     WHEN b.booking_type = 'slot'
                     -- Less whatever the vendor has recorded taking in hand. Until there was a way
                     -- to record it this was always the whole balance, so a vendor who had been
                     -- paid on the day still saw it listed until the sweep dropped it.
                     THEN CASE WHEN b.status = 'confirmed'
                               THEN b.amount_paise - b.advance_paise
                                    - COALESCE((SELECT sum(cr.amount_paise) FROM cash_receipts cr
                                                 WHERE cr.booking_id = b.id AND cr.kind IN ('advance', 'balance')), 0)
                               ELSE 0 END
                     ELSE b.amount_paise - b.discount_paise
                          - COALESCE((SELECT sum(pm.amount_paise) FROM payments pm
                                       WHERE pm.booking_id = b.id AND pm.type IN ${PRICE_TYPES} AND pm.status = 'paid'), 0)
                END::bigint AS "outstandingPaise"
           FROM bookings b
           JOIN events e ON e.id = b.event_id
           LEFT JOIN services s ON s.id = b.service_id
           LEFT JOIN packages p ON p.id = b.package_id
          WHERE b.vendor_id = $1 AND ${EARNING}
       )
       SELECT * FROM due WHERE "outstandingPaise" > 0 ${tail}`;
  }

  // ------------------------------------------------------------- the ledger

  /**
   * STEP 5 — every rupee that moved, in one list, newest first and paginated.
   *
   * A `UNION ALL` of eight sources rather than a ledger table of its own: a ledger table would be a
   * second copy of money that already exists, and the first time it fell behind the vendor's
   * history would be wrong with nothing to compare it against. Each branch is bounded by both the
   * vendor and the date range before the union, so the sort never sees rows it is going to drop.
   */
  async transactions(vendorId: string, opts: { from: string; to: string; kind?: TransactionKind; page: number; pageSize?: number }) {
    const pageSize = opts.pageSize ?? TRANSACTIONS_PAGE;
    const [start, end] = istInstants(opts.from, opts.to);
    const args = [vendorId, start, end, opts.kind ?? null];
    const sql = `
      WITH ledger AS (
        -- Money the gateway captured. A payment that was only created, or failed, is not here.
        SELECT p.paid_at AS at, 'payment' AS kind, 'in' AS direction, p.amount_paise AS amount,
               p.booking_id, p.type::text AS detail, p.razorpay_payment_id AS reference, p.status::text AS status
          FROM payments p JOIN bookings b ON b.id = p.booking_id
         WHERE b.vendor_id = $1 AND p.status = 'paid' AND p.type <> 'refund' AND p.paid_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND p.paid_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        SELECT cr.created_at, 'cash', CASE WHEN cr.kind IN ('advance', 'balance') THEN 'in' ELSE 'out' END,
               cr.amount_paise, cr.booking_id, cr.kind, NULL, 'recorded'
          FROM cash_receipts cr JOIN bookings b ON b.id = cr.booking_id
         WHERE b.vendor_id = $1 AND cr.created_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND cr.created_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        SELECT r.created_at, 'refund', 'out', r.amount_paise, r.booking_id, r.reason, r.razorpay_refund_id, r.status::text
          FROM refunds r JOIN bookings b ON b.id = r.booking_id
         WHERE b.vendor_id = $1 AND r.created_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND r.created_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        SELECT po.created_at, 'payout', 'in', po.amount_paise, po.booking_id, NULL, po.razorpay_transfer_id, po.status::text
          FROM payouts po
         WHERE po.vendor_id = $1 AND po.created_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND po.created_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        SELECT c.created_at, 'charge', 'in', c.amount_paise, c.booking_id, c.kind, NULL, c.status
          FROM booking_charges c JOIN bookings b ON b.id = c.booking_id
         WHERE b.vendor_id = $1 AND c.created_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND c.created_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        SELECT d.created_at, 'commission', 'out', d.amount_paise, d.booking_id, NULL, d.reference, d.status
          FROM commission_dues d
         WHERE d.vendor_id = $1 AND d.created_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND d.created_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
        UNION ALL
        -- Dated by the day the money left, like everywhere else it appears.
        SELECT (x.spent_on + time '00:00') AT TIME ZONE 'Asia/Kolkata', 'expense', 'out', x.amount_paise,
               x.booking_id, x.category, x.payee, 'recorded'
          FROM vendor_expenses x
         WHERE x.vendor_id = $1 AND x.spent_on BETWEEN $2::date AND ($3::date - 1)
        UNION ALL
        SELECT f.paid_at, 'promotion', 'out', f.amount_paise, NULL, NULL, f.razorpay_payment_id, f.status
          FROM featured_purchases f
         WHERE f.vendor_id = $1 AND f.status = 'paid' AND f.paid_at >= $2::timestamp AT TIME ZONE 'Asia/Kolkata' AND f.paid_at < $3::timestamp AT TIME ZONE 'Asia/Kolkata'
      )
      SELECT at, kind, direction, amount::bigint AS "amountPaise", booking_id AS "bookingId",
             detail, reference, status, count(*) OVER ()::int AS total
        FROM ledger WHERE ($4::text IS NULL OR kind = $4)
       ORDER BY at DESC, kind LIMIT $5 OFFSET $6`;

    const { rows } = await this.db.query(sql, [...args, pageSize, (opts.page - 1) * pageSize]);
    const total = rows[0]?.total ?? 0;
    return {
      items: rows.map(({ total: _t, ...r }) => ({ ...r, amountPaise: Number(r.amountPaise) })),
      total,
      page: opts.page,
      pageSize,
      hasMore: opts.page * pageSize < total,
    };
  }

  /** The same ledger, unpaginated and capped, for a download. */
  async ledgerForExport(vendorId: string, from: string, to: string, kind?: TransactionKind, limit = 5000) {
    return (await this.transactions(vendorId, { from, to, kind, page: 1, pageSize: limit })).items;
  }

  // --------------------------------------------------------- reconciliation

  /**
   * STEP 6 — six questions the books have to answer about themselves, each run against the rows
   * rather than against anything this phase computed.
   *
   * Every check is phrased so that **zero is the right answer**, and each returns up to five
   * offending ids so a failure is something to go and look at rather than a number to worry about.
   * Nothing here writes, settles or initiates anything; a reconciliation that fixed what it found
   * would destroy the evidence of how it got there.
   */
  async reconciliation(vendorId: string) {
    const run = async (check: string, description: string, sql: string) => {
      const { rows } = await this.db.query<{ id: string }>(sql, [vendorId]);
      return { check, description, ok: rows.length === 0, count: rows.length, sample: rows.slice(0, 5).map((r) => r.id) };
    };

    const checks = await Promise.all([
      // 1. A confirmed booking is one whose advance was paid. One without is a status that moved
      //    on its own — exactly the transition STEP 6 asks about.
      run(
        'confirmed_without_payment',
        'Online bookings marked confirmed with no captured advance',
        `SELECT b.id FROM bookings b
          WHERE b.vendor_id = $1 AND b.pay_mode = 'online' AND b.status IN ('confirmed', 'completed')
            AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.id AND p.type = 'advance' AND p.status = 'paid')`,
      ),
      // 2. Nothing may be refunded that was never captured.
      run(
        'refund_exceeds_capture',
        'Bookings refunded for more than was ever taken from the customer',
        `SELECT b.id FROM bookings b
          WHERE b.vendor_id = $1
            AND COALESCE((SELECT sum(r.amount_paise) FROM refunds r WHERE r.booking_id = b.id AND r.reason <> 'deposit_return'), 0)
              > COALESCE((SELECT sum(p.amount_paise) FROM payments p WHERE p.booking_id = b.id AND p.type IN ${PRICE_TYPES} AND p.status = 'paid'), 0)
                + b.discount_paise`,
      ),
      // 3. The same gateway payment id must not appear twice — a duplicate webhook that was
      //    written rather than ignored would show up here and nowhere else.
      run(
        'duplicate_payments',
        'The same gateway payment recorded more than once',
        `SELECT min(p.id::text) AS id FROM payments p JOIN bookings b ON b.id = p.booking_id
          WHERE b.vendor_id = $1 AND p.razorpay_payment_id IS NOT NULL AND p.status = 'paid'
          GROUP BY p.razorpay_payment_id, p.booking_id HAVING count(*) > 1`,
      ),
      // 4. Two payouts for one booking would pay the vendor twice.
      run(
        'duplicate_payouts',
        'More than one payout raised for the same booking',
        `SELECT min(id::text) AS id FROM payouts WHERE vendor_id = $1 GROUP BY booking_id HAVING count(*) > 1`,
      ),
      // 5. What was taken off the payouts has to match what was settled against the dues.
      run(
        'commission_deductions',
        'Commission taken from payouts that no settled due accounts for',
        // A literal, not `$1`: the parameter is a uuid everywhere else in this statement, and
        // selecting it as text too makes Postgres deduce two types for one placeholder and refuse.
        `SELECT 'commission_deductions' AS id
          WHERE (SELECT COALESCE(sum(dues_deducted_paise), 0) FROM payouts WHERE vendor_id = $1)
              > (SELECT COALESCE(sum(amount_paise - remaining_paise), 0) FROM commission_dues WHERE vendor_id = $1)`,
      ),
      // 6. A payout is the advance plus agreed charges, less commission and deductions. Anything
      //    else means a balance was computed from something that has since changed.
      run(
        'payout_balance',
        'Payouts whose amount does not match the booking they came from',
        `SELECT po.id FROM payouts po JOIN bookings b ON b.id = po.booking_id
          WHERE po.vendor_id = $1 AND b.pay_mode = 'online'
            AND po.amount_paise + po.dues_deducted_paise <> b.advance_paise + b.charges_paise - b.commission_paise - b.payout_deduction_paise
              + COALESCE((SELECT sum(p.amount_paise) FROM payments p WHERE p.booking_id = b.id AND p.type = 'final' AND p.status = 'paid'), 0)`,
      ),
    ]);

    return { ok: checks.every((c) => c.ok), checkedAt: new Date().toISOString(), checks };
  }

  /**
   * What one booking actually made, after everything it cost.
   *
   * `vendor_expenses.booking_id` has been written and indexed since Phase F and **nothing ever read
   * it back** — a vendor could tag the lorry diesel to the Sharma wedding and then have no way to
   * ask what the Sharma wedding came to. That is the whole feature: the tag was already being
   * collected for a report that did not exist.
   *
   * Every figure is **derived from the source that owns it**, exactly as the window summary is:
   * commission from the booking, repairs from Phase E's reports, extra charges from
   * `booking_charges`, typed costs from the expense book. Nothing is copied into a per-booking
   * table, because a copy needs a sync job and the day the sync falls behind is the day a vendor's
   * profit is quietly wrong with nothing looking broken.
   *
   * Two things it deliberately does not do:
   *
   *   * **No share of overheads.** Godown rent is not divided across the month's bookings by any
   *     rule this code could pick. An expense counts here only when the vendor said which booking
   *     it was for, so a vendor who tags nothing sees costs of zero rather than an invented split.
   *   * **No promotion spend.** Featured placement buys *enquiries*, not one booking, and charging
   *     it to whichever booking happened to follow would be arithmetic pretending to be a fact.
   *
   * Both are left out of the costs and named in the response, so the number is honest about what
   * it is: the direct margin on this job.
   */
  async bookingProfit(vendorId: string, bookingId: string) {
    const b = await this.db.one<{
      id: string; day: string; status: string; amount: number; tax: number; deposit: number;
      refund: number; commission: number; title: string | null; customer: string | null;
    }>(
      this.db,
      `SELECT b.id, to_char(b.day, 'YYYY-MM-DD') AS day, b.status,
              b.amount_paise::bigint AS amount, b.tax_paise::bigint AS tax, b.deposit_paise::bigint AS deposit,
              b.refund_paise::bigint AS refund, b.commission_paise::bigint AS commission,
              e.title, u.name AS customer
         FROM bookings b
         LEFT JOIN events e ON e.id = b.event_id
         LEFT JOIN users u ON u.id = b.customer_id
        WHERE b.id = $1 AND b.vendor_id = $2`,
      [bookingId, vendorId],
    );
    // Another vendor's booking is not found, the same answer as one that does not exist.
    if (!b) throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);

    const [charges, expenses, repairs] = await Promise.all([
      this.db.one<{ amount: number; n: number }>(
        this.db,
        `SELECT COALESCE(sum(amount_paise), 0)::bigint AS amount, count(*)::int AS n
           FROM booking_charges WHERE booking_id = $1 AND status IN ('accepted', 'resolved')`,
        [bookingId],
      ),
      this.db.one<{ amount: number; n: number }>(
        this.db,
        `SELECT COALESCE(sum(amount_paise), 0)::bigint AS amount, count(*)::int AS n
           FROM vendor_expenses WHERE vendor_id = $1 AND booking_id = $2`,
        [vendorId, bookingId],
      ),
      this.db.one<{ amount: number; n: number }>(
        this.db,
        `SELECT COALESCE(sum(actual_cost_paise), 0)::bigint AS amount, count(*)::int AS n
           FROM damage_reports WHERE vendor_id = $1 AND booking_id = $2 AND repair_status = 'repaired'`,
        [vendorId, bookingId],
      ),
    ]);

    const n = (v: unknown) => Number(v ?? 0);
    const earning = ['confirmed', 'completed'].includes(b.status);
    // GST is held for the government and a deposit is the customer's: neither was ever the
    // vendor's to earn, which is the same line `summary` draws.
    const revenue = earning ? Math.max(0, n(b.amount) - n(b.tax) - n(b.deposit) - n(b.refund) + n(charges!.amount)) : 0;
    const commission = earning ? n(b.commission) : 0;
    const costs = commission + n(expenses!.amount) + n(repairs!.amount);

    return {
      bookingId: b.id,
      day: b.day,
      status: b.status,
      eventTitle: b.title,
      customerName: b.customer,
      /** Zero for a booking that never became money, rather than a profit on something cancelled. */
      counted: earning,
      revenue: {
        pricePaise: n(b.amount),
        taxPaise: n(b.tax),
        depositPaise: n(b.deposit),
        refundedPaise: n(b.refund),
        extraChargesPaise: n(charges!.amount),
        extraCharges: n(charges!.n),
        netPaise: revenue,
      },
      costs: {
        commissionPaise: commission,
        expensesPaise: n(expenses!.amount),
        expenses: n(expenses!.n),
        repairsPaise: n(repairs!.amount),
        repairs: n(repairs!.n),
        totalPaise: costs,
      },
      profitPaise: revenue - costs,
      /** Said out loud, because a margin that quietly excludes things is a margin nobody can use. */
      excludes: ['overheads not tagged to this booking', 'promotion spend'],
    };
  }

  // ------------------------------------------------------------ the expense book

  async listExpenses(vendorId: string, opts: { from: string; to: string; category?: string; page: number; pageSize: number }) {
    const args: unknown[] = [vendorId, opts.from, opts.to];
    let where = `vendor_id = $1 AND spent_on BETWEEN $2 AND $3`;
    if (opts.category) {
      args.push(opts.category);
      where += ` AND category = $${args.length}`;
    }
    const total = await this.db.one<{ n: number; amount: number }>(
      this.db,
      `SELECT count(*)::int AS n, COALESCE(sum(amount_paise), 0)::bigint AS amount FROM vendor_expenses WHERE ${where}`,
      args,
    );
    const { rows } = await this.db.query(
      `SELECT ${EXPENSE_COLUMNS} FROM vendor_expenses WHERE ${where}
        ORDER BY spent_on DESC, id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, opts.pageSize, (opts.page - 1) * opts.pageSize],
    );
    return { items: rows, total: total!.n, totalPaise: Number(total!.amount), page: opts.page, pageSize: opts.pageSize };
  }

  /**
   * Writing a cost down, and writing down that it was written down.
   *
   * The row and its history go in one transaction: a book that recorded a change it did not make,
   * or made one it did not record, is worse than either on its own.
   */
  async createExpense(vendorId: string, userId: string, input: ExpenseInput) {
    return this.db.tx(async (client) => {
      const row = await this.writing(client, {
        sql: `INSERT INTO vendor_expenses (vendor_id, category, amount_paise, spent_on, payee, note, payment_method, booking_id, receipt_photo_id, created_by)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${EXPENSE_COLUMNS}`,
        args: [vendorId, input.category, input.amountPaise, input.spentOn, input.payee?.trim() || null, input.note?.trim() || null,
          input.paymentMethod ?? 'cash', input.bookingId ?? null, input.receiptPhotoId ?? null, userId],
      });
      await this.log(client, vendorId, row.id as string, 'recorded', userId, row);
      return row;
    });
  }

  /**
   * Only the fields that were sent are touched, so a vendor fixing an amount does not silently
   * clear the note they wrote last week. `vendor_id` is in the WHERE, never in the SET: an id from
   * another vendor's book matches nothing and gets the same 404 as one that does not exist.
   */
  async updateExpense(vendorId: string, userId: string, id: string, patch: Partial<ExpenseInput>) {
    const columns: Record<string, unknown> = {};
    if (patch.category !== undefined) columns.category = patch.category;
    if (patch.amountPaise !== undefined) columns.amount_paise = patch.amountPaise;
    if (patch.spentOn !== undefined) columns.spent_on = patch.spentOn;
    if (patch.payee !== undefined) columns.payee = patch.payee?.trim() || null;
    if (patch.note !== undefined) columns.note = patch.note?.trim() || null;
    if (patch.paymentMethod !== undefined) columns.payment_method = patch.paymentMethod;
    if (patch.bookingId !== undefined) columns.booking_id = patch.bookingId;
    if (patch.receiptPhotoId !== undefined) columns.receipt_photo_id = patch.receiptPhotoId;
    if (!Object.keys(columns).length) throw new AppError('VALIDATION', 'Nothing to change.', HttpStatus.BAD_REQUEST);

    const keys = Object.keys(columns);
    // Column names come from the fixed list above, never from the request body.
    const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    return this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT ${EXPENSE_COLUMNS} FROM vendor_expenses WHERE id = $1 AND vendor_id = $2 FOR UPDATE`, [id, vendorId]);
      if (!before) throw new AppError('EXPENSE_NOT_FOUND', 'This expense is not available.', HttpStatus.NOT_FOUND);
      const row = await this.writing(client, {
        sql: `UPDATE vendor_expenses SET ${sets}, updated_at = now() WHERE id = $1 AND vendor_id = $2 RETURNING ${EXPENSE_COLUMNS}`,
        args: [id, vendorId, ...keys.map((k) => columns[k])],
      });
      await this.log(client, vendorId, id, 'changed', userId, { before, after: row });
      return row;
    });
  }

  async deleteExpense(vendorId: string, userId: string, id: string) {
    await this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT ${EXPENSE_COLUMNS} FROM vendor_expenses WHERE id = $1 AND vendor_id = $2 FOR UPDATE`, [id, vendorId]);
      if (!before) throw new AppError('EXPENSE_NOT_FOUND', 'This expense is not available.', HttpStatus.NOT_FOUND);
      await client.query('DELETE FROM vendor_expenses WHERE id = $1 AND vendor_id = $2', [id, vendorId]);
      // Written *after* the delete and with no foreign key to the row, so the history outlives it.
      await this.log(client, vendorId, id, 'removed', userId, before);
    });
  }

  /** The history of one expense, or of the whole book. Append-only; see the migration. */
  async expenseHistory(vendorId: string, expenseId?: string, limit = 100) {
    const args: unknown[] = [vendorId];
    let where = 'vendor_id = $1';
    if (expenseId) {
      args.push(expenseId);
      where += ` AND expense_id = $${args.length}`;
    }
    const { rows } = await this.db.query(
      `SELECT id, expense_id AS "expenseId", event, actor_id AS "actorId", data, created_at AS "createdAt"
         FROM vendor_expense_events WHERE ${where} ORDER BY id DESC LIMIT $${args.length + 1}`,
      [...args, limit],
    );
    return { items: rows };
  }

  private log(q: Queryable, vendorId: string, expenseId: string, event: string, actorId: string, data: unknown) {
    return q.query(
      `INSERT INTO vendor_expense_events (expense_id, vendor_id, event, actor_id, data) VALUES ($1, $2, $3, $4, $5)`,
      [expenseId, vendorId, event, actorId, data as object],
    );
  }

  /**
   * Turns the database's two refusals into answers a person can act on. The booking check is a
   * trigger rather than a foreign key (a key would have needed a new unique index on `bookings`),
   * and a trigger raises rather than returning no rows, so it has to be caught rather than tested for.
   */
  private async writing(q: Queryable, { sql, args }: { sql: string; args: unknown[] }) {
    try {
      const row = await this.db.one(q, sql, args);
      if (!row) throw new AppError('EXPENSE_NOT_FOUND', 'This expense is not available.', HttpStatus.NOT_FOUND);
      return row;
    } catch (err) {
      if ((err as { code?: string }).code === '23503') {
        throw new AppError('BOOKING_NOT_FOUND', 'That booking is not one of yours.', HttpStatus.BAD_REQUEST, { field: 'bookingId' });
      }
      throw err;
    }
  }
}
