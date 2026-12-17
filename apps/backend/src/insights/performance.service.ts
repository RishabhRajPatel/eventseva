// Phase H, Module 7 — vendor performance.
//
// ## Every formula, written down
//
// A scorecard that cannot explain itself becomes an argument. Each metric below states what it
// divides by what, over which window, and how many observations it needs before it will say
// anything at all.
//
//   completed            count of bookings with status `completed`
//   accepted             count of bookings the vendor accepted (reached `awaiting_payment` or beyond)
//   rejected             count of bookings with status `rejected` — the vendor declined
//   expired              count the vendor never answered, which is a different failure from declining
//   cancellationRate     cancelled_by_vendor ÷ (confirmed + completed + cancelled_by_vendor)
//   acceptanceRate       accepted ÷ (accepted + rejected + expired)
//   rating               mean of visible reviews
//   responseMinutes      median minutes from the request reaching the vendor to the vendor answering
//   onTimeRate           delivery runs finished by their promised window ÷ runs finished
//   disputeRate          dispute cases raised about this vendor ÷ earning bookings
//   repeatCustomerRate   customers with two or more bookings ÷ distinct customers
//
// ## Minimum samples, and why a new vendor shows blanks
//
// The brief says not to penalize new vendors on insufficient data, and the honest way to do that is
// not to soften the number — it is to decline to produce one. A vendor with two bookings, one of
// which a customer cancelled, does not have a 50% cancellation rate; they have two bookings.
//
// So each metric carries its own `sample` and a minimum. Below the minimum the value is `null` and
// the panel shows "not enough yet". `null` is not zero and must never be rendered as zero, sorted
// as zero, or averaged as zero — which is also why there is no single overall score in this file.
// A composite would have to decide what a missing metric is worth, and every answer to that is
// wrong for somebody.
import { Injectable } from '@nestjs/common';
import { istRange, type RangeQuery } from '../common/date-range';
import { Db } from '../db/db.service';

/** How many observations a metric needs before it is allowed to state a value. */
export const MIN_SAMPLE = {
  cancellationRate: 5,
  acceptanceRate: 5,
  rating: 3,
  responseMinutes: 5,
  onTimeRate: 5,
  disputeRate: 10,
  repeatCustomerRate: 10,
} as const;

export interface Metric {
  value: number | null;
  sample: number;
  min: number;
  enough: boolean;
}

const metric = (value: number | null, sample: number, min: number): Metric => ({
  value: sample >= min ? value : null,
  sample,
  min,
  enough: sample >= min,
});

const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

const PAGE = 25;

@Injectable()
export class PerformanceService {
  constructor(private readonly db: Db) {}

  /**
   * The scorecard for every vendor with activity in the window, in one pass.
   *
   * Each metric is a separate aggregate over a different table, so this is six grouped queries
   * joined in memory rather than one query with six correlated subqueries per vendor — which is
   * the difference between a dashboard that opens and one that times out at a few thousand
   * vendors.
   */
  async vendors(q: RangeQuery & { page?: number; cityId?: number; categoryId?: number; vendorId?: string; sort?: 'bookings' | 'rating' | 'cancellations' }) {
    const { from, to } = istRange(q, todayIst(), 90);
    const page = q.page ?? 1;
    const filters = [from, to, q.cityId ?? null, q.categoryId ?? null, q.vendorId ?? null];

    // 1. The shortlist: which vendors are even in this window, with their booking counts.
    const base = await this.db.query(
      `SELECT v.id, v.business_name AS name, v.status, v.rating_avg AS "ratingAvg", v.rating_count AS "ratingCount",
              v.approved_at AS "approvedAt", ci.name AS city, cat.name_en AS category,
              count(*)::int AS bookings,
              count(*) FILTER (WHERE b.status = 'completed')::int AS completed,
              count(*) FILTER (WHERE b.status IN ('confirmed', 'completed'))::int AS earning,
              count(*) FILTER (WHERE b.status = 'rejected')::int AS rejected,
              count(*) FILTER (WHERE b.status = 'expired')::int AS expired,
              count(*) FILTER (WHERE b.status = 'cancelled_by_vendor')::int AS "cancelledByVendor",
              count(*) FILTER (WHERE b.status NOT IN ('requested', 'rejected', 'expired'))::int AS accepted,
              count(DISTINCT b.customer_id)::int AS customers,
              COALESCE(sum(b.amount_paise) FILTER (WHERE b.status IN ('confirmed', 'completed')), 0)::bigint::text AS "grossPaise"
         FROM bookings b
         JOIN vendors v ON v.id = b.vendor_id
         LEFT JOIN cities ci ON ci.id = v.city_id
         LEFT JOIN categories cat ON cat.id = v.category_id
        WHERE b.day BETWEEN $1 AND $2
          AND ($3::int IS NULL OR v.city_id = $3)
          AND ($4::int IS NULL OR v.category_id = $4)
          AND ($5::uuid IS NULL OR v.id = $5)
        GROUP BY v.id, v.business_name, v.status, v.rating_avg, v.rating_count, v.approved_at, ci.name, cat.name_en
        ORDER BY ${q.sort === 'cancellations' ? 'count(*) FILTER (WHERE b.status = \'cancelled_by_vendor\') DESC' : q.sort === 'rating' ? 'v.rating_avg DESC' : 'count(*) DESC'}, v.id
        LIMIT $6 OFFSET $7`,
      [...filters, PAGE + 1, (page - 1) * PAGE],
    );

    const ids = base.rows.slice(0, PAGE).map((r) => r.id);
    if (!ids.length) return { items: [], page, hasMore: false, from, to, minSample: MIN_SAMPLE };

    const [response, delivery, disputes, repeats, reviews] = await Promise.all([
      this.responseMinutes(ids, from, to),
      this.onTime(ids, from, to),
      this.disputes(ids, from, to),
      this.repeatCustomers(ids, from, to),
      this.reviews(ids, from, to),
    ]);

    const items = base.rows.slice(0, PAGE).map((r) => {
      const decided = r.earning + r.cancelledByVendor;
      const answered = r.accepted + r.rejected + r.expired;
      const rev = reviews.get(r.id);
      const rep = repeats.get(r.id);
      const del = delivery.get(r.id);
      const dis = disputes.get(r.id);
      const resp = response.get(r.id);
      return {
        id: r.id,
        name: r.name,
        status: r.status,
        city: r.city,
        category: r.category,
        approvedAt: r.approvedAt,
        bookings: r.bookings,
        completed: r.completed,
        accepted: r.accepted,
        rejected: r.rejected,
        expired: r.expired,
        cancelledByVendor: r.cancelledByVendor,
        grossPaise: Number(r.grossPaise),
        cancellationRate: metric(decided ? r.cancelledByVendor / decided : null, decided, MIN_SAMPLE.cancellationRate),
        acceptanceRate: metric(answered ? r.accepted / answered : null, answered, MIN_SAMPLE.acceptanceRate),
        rating: metric(rev?.avg ?? null, rev?.count ?? 0, MIN_SAMPLE.rating),
        reviewCount: rev?.count ?? 0,
        responseMinutes: metric(resp?.median ?? null, resp?.count ?? 0, MIN_SAMPLE.responseMinutes),
        onTimeRate: metric(del && del.finished ? del.onTime / del.finished : null, del?.finished ?? 0, MIN_SAMPLE.onTimeRate),
        disputeRate: metric(r.earning ? (dis ?? 0) / r.earning : null, r.earning, MIN_SAMPLE.disputeRate),
        repeatCustomerRate: metric(rep && rep.customers ? rep.repeat / rep.customers : null, rep?.customers ?? 0, MIN_SAMPLE.repeatCustomerRate),
      };
    });

    return { items, page, hasMore: base.rows.length > PAGE, from, to, minSample: MIN_SAMPLE };
  }

  /**
   * One vendor's scorecard, by the same formulas as the list — literally the same code path,
   * filtered to one id, so the detail page can never disagree with the row it was opened from.
   */
  async vendor(vendorId: string, q: RangeQuery) {
    const page = await this.vendors({ ...q, vendorId, page: 1 });
    return (
      page.items[0] ?? {
        id: vendorId,
        from: page.from,
        to: page.to,
        minSample: MIN_SAMPLE,
        bookings: 0,
        /** Not "0% cancellations" — no bookings at all. The difference is the whole point. */
        note: 'No bookings in this window.',
      }
    );
  }

  /**
   * Median minutes from the request landing with the vendor to the vendor answering it.
   *
   * Median rather than mean: one request answered after a three-day holiday would drag a mean so
   * far that a vendor who normally replies in ten minutes looks like one who never replies.
   */
  private async responseMinutes(ids: string[], from: string, to: string) {
    const { rows } = await this.db.query(
      // The bookings in scope come first, and both history passes are restricted to them.
      //
      // The first version aggregated the *whole* of `booking_state_history` in two CTEs and only
      // then joined to the bookings being asked about — correct, and a table scan that grows for
      // ever. At three thousand bookings it was already the slowest part of the page; at a year of
      // real traffic it would have been the reason the page stopped opening. The volume test
      // measured it, which is the only reason it was noticed: nothing about the output was wrong.
      `WITH scope AS (
         SELECT b.id, b.vendor_id
           FROM bookings b
          WHERE b.vendor_id = ANY($1::uuid[]) AND b.day BETWEEN $2 AND $3
       ), asked AS (
         SELECT h.booking_id, min(h.created_at) AS at
           FROM booking_state_history h JOIN scope s ON s.id = h.booking_id
          WHERE h.to_state = 'pending_vendor'
          GROUP BY h.booking_id
       ), answered AS (
         SELECT h.booking_id, min(h.created_at) AS at
           FROM booking_state_history h JOIN scope s ON s.id = h.booking_id
          WHERE h.from_state = 'pending_vendor' AND h.actor_kind = 'vendor'
          GROUP BY h.booking_id
       )
       SELECT s.vendor_id AS id,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(epoch FROM answered.at - asked.at) / 60) AS median,
              count(*)::int AS count
         FROM scope s
         JOIN asked ON asked.booking_id = s.id
         JOIN answered ON answered.booking_id = s.id
        GROUP BY s.vendor_id`,
      [ids, from, to],
    );
    return new Map(rows.map((r) => [r.id, { median: r.median === null ? null : Math.round(Number(r.median)), count: r.count }]));
  }

  /**
   * On-time delivery, counted only where there is delivery data to count.
   *
   * A run is on time when it was completed no later than the end of the window the customer was
   * promised. Categories that never produce a delivery run simply have no sample, which is the
   * truthful answer rather than a perfect score.
   */
  private async onTime(ids: string[], from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT d.vendor_id AS id,
              count(*)::int AS finished,
              count(*) FILTER (WHERE d.completed_at <= d.window_to)::int AS "onTime"
         FROM delivery_runs d
         JOIN bookings b ON b.id = d.booking_id
        WHERE d.vendor_id = ANY($1::uuid[]) AND d.status = 'delivered' AND d.completed_at IS NOT NULL
          AND b.day BETWEEN $2 AND $3
        GROUP BY d.vendor_id`,
      [ids, from, to],
    );
    return new Map(rows.map((r) => [r.id, { finished: r.finished, onTime: r.onTime }]));
  }

  /** Dispute cases raised about this vendor's bookings — Phase G's case files, not the charges. */
  private async disputes(ids: string[], from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT b.vendor_id AS id, count(*)::int AS n
         FROM disputes d JOIN bookings b ON b.id = d.booking_id
        WHERE b.vendor_id = ANY($1::uuid[]) AND b.day BETWEEN $2 AND $3
        GROUP BY b.vendor_id`,
      [ids, from, to],
    );
    return new Map<string, number>(rows.map((r) => [r.id, r.n]));
  }

  /**
   * Repeat customers: of the distinct customers who booked this vendor in the window, how many did
   * so more than once. Counted inside the window, so a long-standing relationship that happened to
   * produce one booking this quarter is not counted as a repeat — the metric is about the window
   * being asked about, not about all of history.
   */
  private async repeatCustomers(ids: string[], from: string, to: string) {
    const { rows } = await this.db.query(
      `WITH per_customer AS (
         SELECT b.vendor_id, b.customer_id, count(*)::int AS n
           FROM bookings b
          WHERE b.vendor_id = ANY($1::uuid[]) AND b.day BETWEEN $2 AND $3
            AND b.status IN ('confirmed', 'completed')
          GROUP BY b.vendor_id, b.customer_id
       )
       SELECT vendor_id AS id, count(*)::int AS customers, count(*) FILTER (WHERE n > 1)::int AS repeat
         FROM per_customer GROUP BY vendor_id`,
      [ids, from, to],
    );
    return new Map(rows.map((r) => [r.id, { customers: r.customers, repeat: r.repeat }]));
  }

  /**
   * The average rating over the window, computed from the reviews rather than read from
   * `vendors.rating_avg` — that column is the all-time average and would not change when the
   * window does, which on a page full of windowed metrics would be quietly wrong.
   */
  private async reviews(ids: string[], from: string, to: string) {
    const { rows } = await this.db.query(
      `SELECT r.vendor_id AS id, round(avg(r.rating)::numeric, 2) AS avg, count(*)::int AS count
         FROM reviews r JOIN bookings b ON b.id = r.booking_id
        WHERE r.vendor_id = ANY($1::uuid[]) AND NOT r.is_hidden AND b.day BETWEEN $2 AND $3
        GROUP BY r.vendor_id`,
      [ids, from, to],
    );
    return new Map(rows.map((r) => [r.id, { avg: r.avg === null ? null : Number(r.avg), count: r.count }]));
  }
}
