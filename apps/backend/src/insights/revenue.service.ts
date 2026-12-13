// Phase H, Module 2 — the platform revenue dashboard.
//
// ## Three numbers that are not the same number
//
// The brief asks for gross booking value, collected revenue and recognized platform income to be
// clearly distinguished, and the reason is that treating any two of them as one is how a
// marketplace talks itself into believing it is profitable.
//
//   **Gross booking value** — what customers agreed to pay vendors, counted on the day of the
//   event. Almost none of it is EventSeva's; it is the size of the marketplace, not its income.
//   Accrual basis: a wedding booked in March for December counts in December.
//
//   **Collected** — money that actually arrived in the account, counted on the day it arrived.
//   Cash basis. An advance taken in March is collected in March even though the event is in
//   December, and a refund sent in April reduces April.
//
//   **Recognized platform income** — what EventSeva has actually earned: commission on bookings
//   that *completed*, plus promotion sales, less the discounts the platform itself funded. A
//   confirmed booking that has not happened yet is shown separately as expected, never added in.
//
// The two bases are never mixed inside one figure. A number is either on the event day or on the
// day the money moved, and every field below says which.
//
// ## Why commission is recognized on completion
//
// The existing dashboard counts commission on `confirmed` and `completed` together; the existing
// summary report counts it on `completed` only. Both were defensible in isolation and together they
// were a contradiction, so this module picks one and says so: **income is recognized when the
// service has been delivered**, because a confirmed booking can still be cancelled and refunded,
// and a figure that has to be taken back was never income. What is confirmed and still ahead
// appears as `expected`, which is a forecast and is labelled as one.
//
// This changes no stored value and no other endpoint. It is a reporting choice in one new place.
import { Injectable } from '@nestjs/common';
import { addDays, istInstants, monthsBetween, type RangeQuery, istRange } from '../common/date-range';
import { Db } from '../db/db.service';

/** The two statuses that mean money, matching the vendor-side P&L from Phase F. */
const EARNING = `b.status IN ('confirmed', 'completed')`;
/** Delivered: the only state in which the platform has finished earning its commission. */
const DELIVERED = `b.status = 'completed'`;
const LOST = `b.status IN ('cancelled_by_customer', 'cancelled_by_vendor', 'rejected', 'expired')`;

const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

interface Row {
  day: string;
  [k: string]: unknown;
}

/** Fills a day-keyed series so a day with nothing in it is a zero rather than a gap. */
function series<T extends Row>(rows: T[], from: string, to: string, zero: Omit<T, 'day'>) {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: T[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push((byDay.get(d) ?? { day: d, ...zero }) as T);
  return out;
}

@Injectable()
export class RevenueService {
  constructor(private readonly db: Db) {}

  /**
   * The whole dashboard for one window, in six queries rather than six hundred.
   *
   * Every aggregate casts to `bigint` before summing. `amount_paise` is an `integer` and int4 tops
   * out at ₹2.14 crore — a sum over a busy month would overflow silently, which is the kind of bug
   * that only shows up once the platform is doing well enough for it to matter.
   */
  async summary(q: RangeQuery) {
    const today = todayIst();
    const { from, to, days } = istRange(q, today);
    const [start, end] = istInstants(from, to);
    const byDay = [from, to];
    const byInstant = [start, end];
    /** Sargable: a function wrapped round the column would put every index out of reach. */
    const within = (col: string) => `${col} >= $1::timestamp AT TIME ZONE 'Asia/Kolkata' AND ${col} < $2::timestamp AT TIME ZONE 'Asia/Kolkata'`;

    // --- 1. the marketplace, on the event day (accrual) -------------------------------------
    const booked = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT
         COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint::text AS "grossBookingValuePaise",
         COALESCE(sum(b.amount_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint::text AS "deliveredValuePaise",
         COALESCE(sum(b.amount_paise) FILTER (WHERE b.status = 'confirmed'), 0)::bigint::text AS "confirmedValuePaise",
         COALESCE(sum(b.amount_paise) FILTER (WHERE ${LOST}), 0)::bigint::text AS "lostValuePaise",
         COALESCE(sum(b.commission_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint::text AS "commissionEarnedPaise",
         COALESCE(sum(b.commission_paise) FILTER (WHERE b.status = 'confirmed'), 0)::bigint::text AS "commissionExpectedPaise",
         COALESCE(sum(b.discount_paise) FILTER (WHERE ${EARNING}), 0)::bigint::text AS "discountPaise",
         COALESCE(sum(b.tax_paise) FILTER (WHERE ${EARNING}), 0)::bigint::text AS "taxPaise",
         COALESCE(sum(b.deposit_paise) FILTER (WHERE ${EARNING}), 0)::bigint::text AS "depositPaise",
         count(*) FILTER (WHERE ${EARNING})::int AS "earningBookings",
         count(*) FILTER (WHERE ${DELIVERED})::int AS "deliveredBookings",
         count(*)::int AS bookings
         FROM bookings b WHERE b.day BETWEEN $1 AND $2`,
      byDay,
    );

    // --- 2. money that actually moved, on the day it moved (cash) ----------------------------
    const collected = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT
         COALESCE(sum(p.amount_paise) FILTER (WHERE p.type = 'advance'), 0)::bigint::text AS "advancesPaise",
         COALESCE(sum(p.amount_paise) FILTER (WHERE p.type = 'final'), 0)::bigint::text AS "balancesPaise",
         COALESCE(sum(p.amount_paise) FILTER (WHERE p.type = 'deposit'), 0)::bigint::text AS "depositsPaise",
         COALESCE(sum(p.amount_paise), 0)::bigint::text AS "capturedPaise"
         FROM payments p
        WHERE p.status IN ('paid', 'refunded') AND p.type <> 'refund' AND ${within('p.paid_at')}`,
      byInstant,
    );
    const refunded = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT COALESCE(sum(r.amount_paise), 0)::bigint::text AS "refundsPaise", count(*)::int AS refunds
         FROM refunds r WHERE r.status IN ('sent', 'processed') AND ${within('r.sent_at')}`,
      byInstant,
    );
    // Cash the vendor was paid, and cash still owed to vendors on bookings in this window.
    const payouts = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT
         COALESCE(sum(o.amount_paise) FILTER (WHERE o.status = 'paid'), 0)::bigint::text AS "paidOutPaise",
         COALESCE(sum(o.amount_paise) FILTER (WHERE o.status IN ('scheduled', 'processing')), 0)::bigint::text AS "payableScheduledPaise",
         COALESCE(sum(o.amount_paise) FILTER (WHERE o.status = 'held'), 0)::bigint::text AS "payableHeldPaise",
         COALESCE(sum(o.dues_deducted_paise), 0)::bigint::text AS "duesDeductedPaise"
         FROM payouts o JOIN bookings b ON b.id = o.booking_id WHERE b.day BETWEEN $1 AND $2`,
      byDay,
    );
    // Promotions the platform sold, on the day they were paid for (cash).
    const featured = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT COALESCE(sum(f.amount_paise), 0)::bigint::text AS "featuredPaise", count(*)::int AS purchases
         FROM featured_purchases f WHERE f.status = 'paid' AND ${within('f.paid_at')}`,
      byInstant,
    );
    // Discounts the platform funded, on the event day of the booking they were used on (accrual,
    // so they line up with the commission they are netted against).
    const discounts = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT COALESCE(sum(r.discount_paise), 0)::bigint::text AS "couponDiscountPaise", count(*)::int AS redemptions
         FROM coupon_redemptions r JOIN bookings b ON b.id = r.booking_id
        WHERE r.status = 'used' AND b.day BETWEEN $1 AND $2`,
      byDay,
    );

    const n = (v: string | undefined) => Number(v ?? 0);
    const commissionEarned = n(booked!.commissionEarnedPaise);
    const couponDiscount = n(discounts!.couponDiscountPaise);
    const featuredPaise = n(featured!.featuredPaise);

    // --- 3. the three headline figures, and nothing hidden inside them -----------------------
    const money = {
      // Accrual, event day. The size of the marketplace.
      grossBookingValuePaise: n(booked!.grossBookingValuePaise),
      deliveredValuePaise: n(booked!.deliveredValuePaise),
      confirmedValuePaise: n(booked!.confirmedValuePaise),
      lostValuePaise: n(booked!.lostValuePaise),

      // Cash, day the money moved.
      capturedPaise: n(collected!.capturedPaise),
      advancesPaise: n(collected!.advancesPaise),
      balancesPaise: n(collected!.balancesPaise),
      depositsPaise: n(collected!.depositsPaise),
      refundsPaise: n(refunded!.refundsPaise),
      netCollectedPaise: n(collected!.capturedPaise) - n(refunded!.refundsPaise),

      // Vendor side.
      paidOutPaise: n(payouts!.paidOutPaise),
      payableScheduledPaise: n(payouts!.payableScheduledPaise),
      payableHeldPaise: n(payouts!.payableHeldPaise),
      duesDeductedPaise: n(payouts!.duesDeductedPaise),

      // Recognized platform income: earned commission, plus promotions sold, less funded discounts.
      commissionEarnedPaise: commissionEarned,
      featuredPaise,
      couponDiscountPaise: couponDiscount,
      recognisedIncomePaise: commissionEarned + featuredPaise - couponDiscount,

      // A forecast, kept out of the figure above on purpose.
      commissionExpectedPaise: n(booked!.commissionExpectedPaise),
    };

    const [daily, monthly, byCategory, byCity, cancellations] = await Promise.all([
      this.daily(from, to),
      this.monthly(from, to),
      this.byCategory(from, to),
      this.byCity(from, to),
      this.cancellations(from, to),
    ]);

    return {
      from,
      to,
      days,
      counts: {
        bookings: Number(booked!.bookings),
        earningBookings: Number(booked!.earningBookings),
        deliveredBookings: Number(booked!.deliveredBookings),
        refunds: Number(refunded!.refunds),
        featuredPurchases: Number(featured!.purchases),
        couponRedemptions: Number(discounts!.redemptions),
      },
      money,
      daily,
      monthly,
      byCategory,
      byCity,
      cancellations,
      /** So the panel can label each figure without hard-coding the rules in two places. */
      basis: {
        grossBookingValuePaise: 'event-day',
        capturedPaise: 'cash',
        refundsPaise: 'cash',
        recognisedIncomePaise: 'event-day, delivered only',
        commissionExpectedPaise: 'event-day, confirmed and not yet delivered',
      },
    };
  }

  /** Both bases, day by day: booked on the event day, collected on the day the money arrived. */
  private async daily(from: string, to: string) {
    const [start, end] = istInstants(from, to);
    const booked = await this.db.query(
      `SELECT to_char(b.day, 'YYYY-MM-DD') AS day,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS gross,
              COALESCE(sum(b.commission_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint AS commission,
              count(*) FILTER (WHERE ${EARNING})::int AS bookings
         FROM bookings b WHERE b.day BETWEEN $1 AND $2 GROUP BY 1`,
      [from, to],
    );
    const cash = await this.db.query(
      `SELECT to_char((p.paid_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day,
              COALESCE(sum(p.amount_paise), 0)::bigint AS captured
         FROM payments p
        WHERE p.status IN ('paid', 'refunded') AND p.type <> 'refund'
          AND p.paid_at >= $1::timestamp AT TIME ZONE 'Asia/Kolkata' AND p.paid_at < $2::timestamp AT TIME ZONE 'Asia/Kolkata'
        GROUP BY 1`,
      [start, end],
    );
    const cashByDay = new Map(cash.rows.map((r) => [r.day, Number(r.captured)]));
    return series(
      booked.rows.map((r) => ({
        day: r.day,
        grossPaise: Number(r.gross),
        commissionPaise: Number(r.commission),
        bookings: r.bookings,
        capturedPaise: cashByDay.get(r.day) ?? 0,
      })),
      from,
      to,
      { grossPaise: 0, commissionPaise: 0, bookings: 0, capturedPaise: 0 },
    ).map((d) => ({ ...d, capturedPaise: cashByDay.get(d.day) ?? d.capturedPaise }));
  }

  /** The same, by month, so a year-long range is twelve rows rather than three hundred. */
  private async monthly(from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT to_char(b.day, 'YYYY-MM') AS month,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS gross,
              COALESCE(sum(b.commission_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint AS commission,
              count(*) FILTER (WHERE ${EARNING})::int AS bookings
         FROM bookings b WHERE b.day BETWEEN $1 AND $2 GROUP BY 1`,
      [from, to],
    );
    const byMonth = new Map(rows.map((r) => [r.month, r]));
    return monthsBetween(from, to).map((month) => {
      const r = byMonth.get(month);
      return {
        month,
        grossPaise: Number(r?.gross ?? 0),
        commissionPaise: Number(r?.commission ?? 0),
        bookings: r?.bookings ?? 0,
      };
    });
  }

  private async byCategory(from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT c.id, c.slug, c.name_en AS name,
              count(*) FILTER (WHERE ${EARNING})::int AS bookings,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS gross,
              COALESCE(sum(b.commission_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint AS commission,
              count(*) FILTER (WHERE ${LOST})::int AS lost
         FROM bookings b
         JOIN vendors v ON v.id = b.vendor_id
         JOIN categories c ON c.id = v.category_id
        WHERE b.day BETWEEN $1 AND $2
        GROUP BY c.id, c.slug, c.name_en
       HAVING count(*) FILTER (WHERE ${EARNING}) > 0
        ORDER BY 5 DESC`,
      [from, to],
    );
    return rows.map((r) => ({ ...r, gross: undefined, commission: undefined, grossPaise: Number(r.gross), commissionPaise: Number(r.commission) }));
  }

  /**
   * By city — **the event's city, not the vendor's.** Revenue belongs where the money was spent,
   * and a Jaipur caterer working a Delhi wedding earned that money in Delhi. The two differ often
   * enough that the choice is worth stating; it is the same basis Phase G's coupon city
   * restrictions use, so the two reports agree with each other.
   */
  private async byCity(from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT ci.id, ci.name,
              count(*) FILTER (WHERE ${EARNING})::int AS bookings,
              COALESCE(sum(b.amount_paise) FILTER (WHERE ${EARNING}), 0)::bigint AS gross,
              COALESCE(sum(b.commission_paise) FILTER (WHERE ${DELIVERED}), 0)::bigint AS commission,
              count(DISTINCT b.vendor_id) FILTER (WHERE ${EARNING})::int AS vendors
         FROM bookings b
         JOIN events e ON e.id = b.event_id
         JOIN cities ci ON ci.id = e.city_id
        WHERE b.day BETWEEN $1 AND $2
        GROUP BY ci.id, ci.name
       HAVING count(*) FILTER (WHERE ${EARNING}) > 0
        ORDER BY 4 DESC`,
      [from, to],
    );
    return rows.map((r) => ({ ...r, gross: undefined, commission: undefined, grossPaise: Number(r.gross), commissionPaise: Number(r.commission) }));
  }

  /**
   * Cancellation statistics, split by who caused it — which is the only split that leads anywhere.
   * A customer cancelling is a refund question; a vendor cancelling is a supply question; an
   * expiry is a response-time question. One combined "cancellation rate" answers none of them.
   */
  private async cancellations(from: string, to: string) {
    const r = await this.db.one<Record<string, string>>(
      this.db,
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE b.status = 'cancelled_by_customer')::int AS "byCustomer",
         count(*) FILTER (WHERE b.status = 'cancelled_by_vendor')::int AS "byVendor",
         count(*) FILTER (WHERE b.status = 'rejected')::int AS rejected,
         count(*) FILTER (WHERE b.status = 'expired')::int AS expired,
         count(*) FILTER (WHERE ${EARNING})::int AS earning,
         COALESCE(sum(b.amount_paise) FILTER (WHERE b.status = 'cancelled_by_customer'), 0)::bigint::text AS "byCustomerPaise",
         COALESCE(sum(b.amount_paise) FILTER (WHERE b.status = 'cancelled_by_vendor'), 0)::bigint::text AS "byVendorPaise",
         COALESCE(sum(b.refund_paise) FILTER (WHERE ${LOST}), 0)::bigint::text AS "refundedPaise"
         FROM bookings b WHERE b.day BETWEEN $1 AND $2`,
      [from, to],
    );
    const total = Number(r!.total);
    const decided = total - Number(r!.expired);
    return {
      total,
      byCustomer: Number(r!.byCustomer),
      byVendor: Number(r!.byVendor),
      rejected: Number(r!.rejected),
      expired: Number(r!.expired),
      byCustomerPaise: Number(r!.byCustomerPaise),
      byVendorPaise: Number(r!.byVendorPaise),
      refundedPaise: Number(r!.refundedPaise),
      /**
       * Share of all bookings in the window that a vendor cancelled or let expire. Null rather
       * than zero when there is nothing to divide by — "0%" and "no bookings" are different facts
       * and a dashboard that prints the first for the second is lying quietly.
       */
      vendorFailureRate: decided > 0 ? (Number(r!.byVendor) + Number(r!.rejected)) / decided : null,
    };
  }
}
