// Phase H, Module 1 — the fraud rule catalogue.
//
// Rule-based, as the brief asks, and written out in one file so that the weights and the reasoning
// behind them are reviewed together. Every rule is the same shape: count something over a window,
// and if it clears a threshold, record a signal worth N points.
//
// ## What a score is, and what it is not
//
// A score is **a reason to look**, not a finding. Nothing in this module blocks a customer,
// suspends a vendor, cancels a booking or holds a payout. The highest-scoring subject in the
// system gets exactly one thing: a case in a queue with a person's name on it. The brief says this
// twice and it is worth saying again here, next to the code that could most easily be made to do
// otherwise.
//
// Acting on a case still goes through the routes that already exist for acting —
// `POST /v1/admin/users/:id/block` and `POST /v1/admin/vendors/:id/suspend` — each with its own
// role, its own step-up and its own audit row. A risk case cannot reach them.
//
// ## Why these thresholds
//
// They are set where a normal customer does not reach them. Eight bookings in a day is not a
// wedding; it is somebody testing something. Five failed payments in a day is not a bad card; a bad
// card fails twice and then the person gives up or calls. The numbers are deliberately loose
// enough that the queue stays readable — a detector that flags a hundred people a day gets ignored,
// which is worse than not having one.
//
// They are also, honestly, untuned against real fraud, because this platform has not yet seen any.
// They are a starting point with the reasoning written down, which is what makes them adjustable
// later by somebody who has data.
//
// ## What is not collected
//
// `evidence` holds counts and internal ids. No phone numbers, no OTP codes, no payment-instrument
// details, no IP addresses, no message contents. A reviewer who needs the customer's phone number
// opens the customer, where support already has it and where reading it is itself role-checked.

export type SubjectKind = 'user' | 'vendor';
export type Severity = 'low' | 'medium' | 'high';

export interface RiskRule {
  /** Stable identifier; stored on the signal, so renaming one is a migration and not a rename. */
  readonly rule: string;
  readonly label: string;
  readonly subject: SubjectKind;
  readonly severity: Severity;
  /** Points added to the subject's score while this signal is live. */
  readonly score: number;
  /** How far back the rule counts, in hours. */
  readonly windowHours: number;
  /** Plain-English threshold, shown in the panel next to the signal. */
  readonly fires: string;
  /**
   * Returns `(subject_id uuid, evidence jsonb)` for every subject that clears the threshold.
   * `$1` is the start of the window and `$2` the end — half-open, `[from, to)`.
   */
  readonly sql: string;
}

export const RISK_RULES: readonly RiskRule[] = [
  {
    rule: 'otp_attempts',
    label: 'Repeated sign-in attempts',
    subject: 'user',
    severity: 'high',
    score: 20,
    windowHours: 24,
    fires: 'six or more codes requested, or ten failed attempts, in a day',
    // Only accounts that exist. A code requested for a number nobody has registered is already
    // handled by the per-IP and per-phone rate limits in `auth`, and turning it into a risk row
    // would mean storing a phone number that belongs to no user here — the one piece of personal
    // data this module has no reason to hold.
    sql: `
      SELECT u.id AS subject_id,
             jsonb_build_object(
               'codesRequested', count(*)::int,
               'failedAttempts', COALESCE(sum(o.attempts), 0)::int,
               'neverUsed', count(*) FILTER (WHERE o.used_at IS NULL)::int
             ) AS evidence
        FROM otp_requests o
        JOIN users u ON u.phone = o.phone AND u.deleted_at IS NULL
       WHERE o.created_at >= $1 AND o.created_at < $2
       GROUP BY u.id
      HAVING count(*) >= 6 OR COALESCE(sum(o.attempts), 0) >= 10`,
  },

  {
    rule: 'booking_burst',
    label: 'Unusual number of bookings',
    subject: 'user',
    severity: 'medium',
    score: 15,
    windowHours: 24,
    fires: 'eight or more bookings created in a day',
    sql: `
      SELECT b.customer_id AS subject_id,
             jsonb_build_object(
               'bookings', count(*)::int,
               'vendors', count(DISTINCT b.vendor_id)::int,
               'cancelled', count(*) FILTER (WHERE b.status IN ('cancelled_by_customer', 'cancelled_by_vendor'))::int,
               'valuePaise', COALESCE(sum(b.amount_paise), 0)::bigint
             ) AS evidence
        FROM bookings b
       WHERE b.created_at >= $1 AND b.created_at < $2
       GROUP BY b.customer_id
      HAVING count(*) >= 8`,
  },

  {
    rule: 'payment_failures',
    label: 'Repeated payment failures',
    subject: 'user',
    severity: 'medium',
    score: 15,
    windowHours: 24,
    fires: 'five or more failed payments in a day',
    // A declined card is ordinary. A card declined five times in a day, across several bookings, is
    // either a person in trouble — who support should call — or a card that is not theirs.
    sql: `
      SELECT b.customer_id AS subject_id,
             jsonb_build_object(
               'failedPayments', count(*)::int,
               'bookings', count(DISTINCT p.booking_id)::int
             ) AS evidence
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
       WHERE p.status = 'failed' AND p.created_at >= $1 AND p.created_at < $2
       GROUP BY b.customer_id
      HAVING count(*) >= 5`,
  },

  {
    rule: 'refund_repeat',
    label: 'Repeated refund requests',
    subject: 'user',
    severity: 'medium',
    score: 20,
    windowHours: 24 * 30,
    fires: 'three or more requests in a month, with a repeat on one booking or two refusals',
    // Phase G already refuses a *second live* request on one booking. What this catches is the
    // pattern underneath that rule: asking again each time the last one is refused.
    sql: `
      SELECT b.customer_id AS subject_id,
             jsonb_build_object(
               'requests', count(*)::int,
               'bookings', count(DISTINCT r.booking_id)::int,
               'rejected', count(*) FILTER (WHERE r.status = 'rejected')::int,
               'askedPaise', COALESCE(sum(r.amount_paise), 0)::bigint
             ) AS evidence
        FROM refund_requests r
        JOIN bookings b ON b.id = r.booking_id
       WHERE r.created_at >= $1 AND r.created_at < $2
       GROUP BY b.customer_id
      HAVING count(*) >= 3
         AND (count(*) > count(DISTINCT r.booking_id) OR count(*) FILTER (WHERE r.status = 'rejected') >= 2)`,
  },

  {
    rule: 'coupon_unusual',
    label: 'Unusual coupon usage',
    subject: 'user',
    severity: 'medium',
    score: 15,
    windowHours: 24 * 30,
    fires: 'five or more redemptions, or ₹20,000 of discount, in a month',
    sql: `
      SELECT r.customer_id AS subject_id,
             jsonb_build_object(
               'redemptions', count(*)::int,
               'coupons', count(DISTINCT r.coupon_id)::int,
               'discountPaise', COALESCE(sum(r.discount_paise), 0)::bigint
             ) AS evidence
        FROM coupon_redemptions r
       WHERE r.status IN ('applied', 'used') AND r.created_at >= $1 AND r.created_at < $2
       GROUP BY r.customer_id
      HAVING count(*) >= 5 OR COALESCE(sum(r.discount_paise), 0) >= 2000000`,
  },

  {
    rule: 'new_account_high_value',
    label: 'New account, immediate high-value booking',
    subject: 'user',
    severity: 'medium',
    score: 15,
    windowHours: 24 * 7,
    fires: '₹1,00,000 or more booked within an hour of the account being created',
    sql: `
      SELECT u.id AS subject_id,
             jsonb_build_object(
               'bookings', count(*)::int,
               'valuePaise', COALESCE(sum(b.amount_paise), 0)::bigint,
               'minutesAfterSignup', floor(EXTRACT(epoch FROM min(b.created_at) - u.created_at) / 60)::int
             ) AS evidence
        FROM users u
        JOIN bookings b ON b.customer_id = u.id
       WHERE u.created_at >= $1 AND u.created_at < $2
         AND b.created_at < u.created_at + interval '1 hour'
       GROUP BY u.id, u.created_at
      HAVING COALESCE(sum(b.amount_paise), 0) >= 10000000`,
  },

  {
    rule: 'vendor_cancellations',
    label: 'Repeated vendor cancellations',
    subject: 'vendor',
    severity: 'high',
    score: 25,
    windowHours: 24 * 30,
    fires: 'three or more cancellations of confirmed bookings in a month',
    // A vendor cancelling after the customer has paid is the most expensive thing a vendor can do
    // to the platform, which is why this one carries the heaviest weight in the catalogue.
    sql: `
      SELECT b.vendor_id AS subject_id,
             jsonb_build_object(
               'cancellations', count(*)::int,
               'valuePaise', COALESCE(sum(b.amount_paise), 0)::bigint,
               'refundedPaise', COALESCE(sum(b.refund_paise), 0)::bigint
             ) AS evidence
        FROM bookings b
       WHERE b.status = 'cancelled_by_vendor'
         AND b.updated_at >= $1 AND b.updated_at < $2
       GROUP BY b.vendor_id
      HAVING count(*) >= 3`,
  },

  {
    rule: 'inventory_manipulation',
    label: 'Unusual inventory corrections',
    subject: 'vendor',
    severity: 'high',
    score: 20,
    windowHours: 24 * 7,
    fires: 'ten or more write-offs or manual corrections, or 100 units moved, in a week',
    // Stock written off or "corrected" downwards is stock that stops being bookable and, for rented
    // items, stock a deposit can be claimed against. Occasional corrections are ordinary; a steady
    // stream of them is worth a look.
    sql: `
      SELECT i.vendor_id AS subject_id,
             jsonb_build_object(
               'corrections', count(*)::int,
               'items', count(DISTINCT m.inventory_item_id)::int,
               'unitsMoved', COALESCE(sum(abs(m.qty)), 0)::bigint,
               'kinds', jsonb_agg(DISTINCT m.kind)
             ) AS evidence
        FROM inventory_movements m
        JOIN inventory_items i ON i.id = m.inventory_item_id
       WHERE m.kind IN ('adjusted', 'written_off', 'missing', 'removed')
         AND m.created_at >= $1 AND m.created_at < $2
       GROUP BY i.vendor_id
      HAVING count(*) >= 10 OR COALESCE(sum(abs(m.qty)), 0) >= 100`,
  },
];

/**
 * How long a signal keeps counting towards a subject's score. A rule that fired in March should
 * not still be the reason somebody is in the queue in September.
 */
export const SIGNAL_LIFETIME_DAYS = 30;

/**
 * Bands, and the one threshold that matters.
 *
 * A score is the sum of a subject's live signals, capped at 100 — capped because the cap is what
 * stops one noisy rule firing repeatedly from manufacturing certainty out of repetition.
 *
 * `REVIEW_AT` is the only automatic consequence in the whole module: at 40 or above, a case opens
 * and a person is asked to look. Below it, the signals are still recorded and still visible in the
 * suspicious-activity list — nobody is asked to drop what they are doing.
 */
export const SCORE_CAP = 100;
export const REVIEW_AT = 40;

export const bandFor = (score: number): Severity => (score >= 60 ? 'high' : score >= REVIEW_AT ? 'medium' : 'low');

export const ruleByName = (name: string): RiskRule | undefined => RISK_RULES.find((r) => r.rule === name);
