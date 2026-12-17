// Database invariants the booking, rental and payment flows must never break, whatever order
// concurrent requests happen to run in.
//
// These are deliberately written against the schema rather than against any one scenario, so the
// same check runs after every stress run in `p0-pass2-stress.spec.ts`. A race that leaves a
// consistent database is not a bug; a race that answers 200 and leaves two live reservations on one
// resource is, even if the response looked fine. Only the database can tell those apart.
import type { Db } from '../src/db/db.service';

export interface Violation {
  /** Short name of the invariant that broke, for the failure message. */
  rule: string;
  rows: Record<string, unknown>[];
}

interface Check {
  rule: string;
  /** Returns the offending rows; empty means the invariant holds. */
  sql: string;
}

/** A live hold or reservation, for a given table alias — the same rule `reservations.ts` uses. */
const live = (t: string) => `(${t}.status = 'active' OR (${t}.status = 'hold' AND ${t}.expires_at > now()))`;

const CHECKS: Check[] = [
  // ---------- retries must not become second bookings ----------
  {
    rule: 'no two bookings share one customer idempotency key',
    sql: `SELECT customer_id, idempotency_key, count(*)::int AS n
            FROM bookings WHERE idempotency_key IS NOT NULL
           GROUP BY customer_id, idempotency_key HAVING count(*) > 1`,
  },
  {
    rule: 'no two checkouts share one customer idempotency key',
    sql: `SELECT customer_id, idempotency_key, count(*)::int AS n
            FROM checkouts WHERE idempotency_key IS NOT NULL
           GROUP BY customer_id, idempotency_key HAVING count(*) > 1`,
  },

  // ---------- nothing exclusive is held twice ----------
  {
    rule: 'no two live reservations overlap on one resource',
    sql: `SELECT a.resource_id, a.booking_id AS a_booking, b.booking_id AS b_booking
            FROM reservations a JOIN reservations b
              ON b.resource_id = a.resource_id AND b.id > a.id AND b.period && a.period
           WHERE ${live('a')} AND ${live('b')}`,
  },
  {
    rule: 'a vendor day-slot is taken at most once',
    sql: `SELECT vendor_id, day, count(*)::int AS n FROM availability
           GROUP BY vendor_id, day
          HAVING count(*) > 1 AND (bool_or(slot = 'full') OR count(DISTINCT slot) <> count(*))`,
  },

  // ---------- stock is never oversold ----------
  {
    // The busiest instant of each item pool, the way `peakUsed` finds it: a peak always begins
    // where some hold begins, so every hold's start is a candidate.
    rule: 'live rental holds never exceed the stock the vendor owns',
    sql: `WITH h AS (
            SELECT pool_key, qty, period, until_returned FROM capacity_holds
             WHERE pool_key LIKE 'item:%' AND ${live('capacity_holds')}
          ), peak AS (
            SELECT p.pool_key,
                   (SELECT COALESCE(sum(h2.qty), 0) FROM h h2
                     WHERE h2.pool_key = p.pool_key
                       AND (h2.period @> p.t OR (h2.until_returned AND lower(h2.period) <= p.t))) AS used
              FROM (SELECT pool_key, lower(period) AS t FROM h) p
          )
          SELECT peak.pool_key, max(peak.used)::int AS used, (i.total_qty - i.repair_qty) AS usable
            FROM peak JOIN inventory_items i ON i.id = substring(peak.pool_key from 6)::uuid
           GROUP BY peak.pool_key, i.total_qty, i.repair_qty
          HAVING max(peak.used) > (i.total_qty - i.repair_qty)`,
  },
  {
    rule: 'a confirmed engine booking holds everything it needs',
    sql: `WITH held AS (
            SELECT b.id, b.snapshot, jsonb_array_length(b.snapshot->'needs') AS needs,
                   (SELECT count(*) FROM reservations r WHERE r.booking_id = b.id AND ${live('r')})
                 + (SELECT count(*) FROM capacity_holds c WHERE c.booking_id = b.id AND ${live('c')}) AS live_holds
              FROM bookings b
             WHERE b.status = 'confirmed' AND b.booking_type <> 'slot' AND b.snapshot ? 'needs'
          )
          SELECT id, needs, live_holds FROM held WHERE needs <> live_holds`,
  },
  {
    rule: 'a closed booking holds nothing',
    sql: `SELECT b.id, b.status FROM bookings b
           WHERE b.status IN ('expired', 'rejected', 'cancelled_by_customer', 'cancelled_by_vendor')
             AND (EXISTS (SELECT 1 FROM reservations r WHERE r.booking_id = b.id AND r.status IN ('hold', 'active'))
               OR EXISTS (SELECT 1 FROM capacity_holds c WHERE c.booking_id = b.id AND c.status IN ('hold', 'active')))`,
  },

  // ---------- money ----------
  {
    rule: 'no booking is paid for twice',
    sql: `SELECT booking_id, type, count(*)::int AS n FROM payments
           WHERE status = 'paid' AND type <> 'refund'
           GROUP BY booking_id, type HAVING count(*) > 1`,
  },
  {
    // Only for payments that stand alone. One cart is paid with a single provider payment whose id
    // is then written to every share — `payments.order_group_id`'s own comment says so, and the
    // unique index carries the same `WHERE order_group_id IS NULL`.
    rule: 'one provider payment id is never recorded against two standalone payments',
    sql: `SELECT razorpay_payment_id, count(*)::int AS n FROM payments
           WHERE razorpay_payment_id IS NOT NULL AND type <> 'refund' AND order_group_id IS NULL
           GROUP BY razorpay_payment_id HAVING count(*) > 1`,
  },
  {
    // The cart equivalent: one payment id may cover several shares, but only of the same order.
    rule: 'one provider payment id never covers two different orders',
    sql: `SELECT razorpay_payment_id, count(DISTINCT order_group_id)::int AS orders FROM payments
           WHERE razorpay_payment_id IS NOT NULL AND order_group_id IS NOT NULL
           GROUP BY razorpay_payment_id HAVING count(DISTINCT order_group_id) > 1`,
  },
  {
    rule: 'no orphaned payment order (an order with no shares)',
    sql: `SELECT o.id, o.status FROM payment_orders o
           WHERE NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_group_id = o.id)`,
  },
  {
    rule: 'a paid order was applied to its shares',
    sql: `SELECT o.id FROM payment_orders o
           WHERE o.status = 'paid'
             AND EXISTS (SELECT 1 FROM payments p WHERE p.order_group_id = o.id AND p.status = 'created')`,
  },
  {
    rule: 'an order is worth exactly the sum of its shares',
    sql: `SELECT o.id, o.amount_paise, (SELECT COALESCE(sum(p.amount_paise), 0)::int FROM payments p WHERE p.order_group_id = o.id) AS shares
            FROM payment_orders o
           WHERE o.status <> 'replaced'
             AND o.amount_paise <> (SELECT COALESCE(sum(p.amount_paise), 0)::int FROM payments p WHERE p.order_group_id = o.id)`,
  },
  {
    rule: 'never more refunded than was taken',
    sql: `SELECT b.id,
                 (SELECT COALESCE(sum(p.amount_paise), 0)::int FROM payments p
                   WHERE p.booking_id = b.id AND p.type <> 'refund' AND p.status IN ('paid', 'refunded')) AS taken,
                 (SELECT COALESCE(sum(r.amount_paise), 0)::int FROM refunds r WHERE r.booking_id = b.id) AS given
            FROM bookings b
           WHERE (SELECT COALESCE(sum(r.amount_paise), 0)::int FROM refunds r WHERE r.booking_id = b.id)
               > (SELECT COALESCE(sum(p.amount_paise), 0)::int FROM payments p
                   WHERE p.booking_id = b.id AND p.type <> 'refund' AND p.status IN ('paid', 'refunded'))`,
  },
];

/** Every invariant that is broken right now. Empty is what a healthy database looks like. */
export async function violations(db: Db): Promise<Violation[]> {
  const found: Violation[] = [];
  for (const c of CHECKS) {
    const { rows } = await db.query(c.sql);
    if (rows.length) found.push({ rule: c.rule, rows });
  }
  return found;
}

export const INVARIANT_COUNT = CHECKS.length;

// ---------- connections ----------

export interface Connections {
  /** Backends this database has open, by state. */
  byState: Record<string, number>;
  /** Transactions left open with nothing running — a client that took a connection and never gave it back. */
  idleInTransaction: number;
  total: number;
}

/**
 * What the database thinks this test's connections are doing. A pooled client that is released
 * without its transaction being ended shows up here as `idle in transaction` and stays until the
 * `idle_in_transaction_session_timeout` kills it, holding every lock it took.
 */
export async function connections(db: Db): Promise<Connections> {
  const { rows } = await db.query<{ state: string | null; n: number }>(
    `SELECT state, count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
      GROUP BY state`,
  );
  const byState: Record<string, number> = {};
  for (const r of rows) byState[r.state ?? 'unknown'] = r.n;
  return {
    byState,
    idleInTransaction: (byState['idle in transaction'] ?? 0) + (byState['idle in transaction (aborted)'] ?? 0),
    total: rows.reduce((sum, r) => sum + r.n, 0),
  };
}

/** Deadlocks Postgres has had to break up in this database. A lock-order bug moves it. */
export async function deadlocks(db: Db): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()`);
  return r.rows[0].n;
}

/**
 * Waits for the pool to settle, then reports it. Side effects a request fired off but did not wait
 * for (a notification being written after the reply went out) are still finishing when the
 * assertion runs, so a single reading would be measuring the test's own timing, not a leak.
 */
export async function settledConnections(db: Db, tries = 20): Promise<Connections> {
  let last = await connections(db);
  for (let i = 0; i < tries && last.idleInTransaction > 0; i++) {
    await new Promise((r) => setTimeout(r, 100));
    last = await connections(db);
  }
  return last;
}
