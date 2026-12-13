/**
 * Phase C — a vendor's stock as five numbers that always add up, and a history that can account for
 * every one of them.
 *
 *     total = available + booked + out + damaged + maintenance
 *
 * `booked` and `out` are the same money to the booking engine — both block the pool — but they are
 * not the same thing in a yard, and the question "is this stock physically here?" is the one a
 * vendor asks before promising it to somebody:
 *
 *   booked   reserved for a booking whose time covers now, still sitting in the yard
 *   out      dispatched and not yet checked back in (`until_returned`) — physically gone
 *
 * Stock is never counted twice. The engine's `capacity_holds` remains the only record of what a
 * booking holds; nothing here writes a reservation into a second table, and the history below reads
 * reservations from the holds rather than keeping its own copy that could drift from them.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { lockPool, peakUsed } from '../engine/reservations';

/** What a vendor can do to their own stock by hand. Everything else happens through a booking. */
export const STOCK_ACTIONS = ['add', 'remove', 'damage', 'repair', 'maintenance', 'service', 'write_off', 'adjust'] as const;
export type StockAction = (typeof STOCK_ACTIONS)[number];

/** Movement kinds the history can show, including the two it reads from the booking engine's holds. */
export const MOVEMENT_KINDS = [
  'initial', 'added', 'removed', 'adjusted', 'damaged', 'repaired', 'maintenance', 'serviced',
  'written_off', 'missing', 'dispatch', 'return', 'reserved', 'blocked', 'released', 'hold_expired',
] as const;

const MAX_STOCK = 100_000;
const HISTORY_PAGE = 50;
const MAX_HISTORY_PAGE = 200;
/** How far ahead "what is committed" looks when the dashboard reports the busiest moment. */
const LOOKAHEAD_DAYS = 90;

const bad = (code: string, message: string, details?: Record<string, unknown>, status = HttpStatus.BAD_REQUEST) => new AppError(code, message, status, details);
const poolKey = (itemId: string) => `item:${itemId}`;

/** A live hold: active, or one whose time has not run out. The same test the engine applies. */
const LIVE = `(h.status = 'active' OR (h.status = 'hold' AND h.expires_at > now()))`;

/**
 * The two halves of what a pool is holding **at one moment**, per item, as a joinable subquery.
 *
 * The moment matters, and it is the answer to the question this phase was asked to settle: is stock
 * "available" because it is in the yard, or because nobody has reserved it? Both, and which one you
 * mean depends on *when*. A hundred chairs with every one of them booked for next Saturday are a
 * hundred available chairs today and none that day. So the five numbers are always quoted as of a
 * moment — now unless the caller names another — rather than being collapsed into one figure that
 * would be wrong on one of the two days.
 *
 * `out` is counted separately rather than derived afterwards, so a dispatched hold is never added
 * into both numbers: the duplicate deduction this phase exists to prevent.
 *
 * @param p the 1-based placeholder carrying the moment; NULL in it means now.
 */
/**
 * The most of an item committed at any one moment from now on — the same arithmetic `peakUsed` does
 * for a single item, as a join so a dashboard of two thousand items is still one query.
 *
 * A peak always begins where some hold begins, so only those instants need testing.
 */
const PEAK_AHEAD = `LEFT JOIN LATERAL (
  WITH h AS (
    SELECT ch.qty, ch.period, ch.until_returned FROM capacity_holds ch
     WHERE ch.pool_key = 'item:' || i.id AND (ch.status = 'active' OR (ch.status = 'hold' AND ch.expires_at > now()))
       AND (upper(ch.period) > now() OR ch.until_returned)
  )
  SELECT COALESCE(max((SELECT sum(h2.qty) FROM h h2 WHERE h2.period @> p.t OR (h2.until_returned AND lower(h2.period) <= p.t))), 0)::int AS peak
    FROM (SELECT greatest(lower(period), now()) AS t FROM h) p
) ahead ON true`;

export const heldAt = (p: number) => `LEFT JOIN LATERAL (
  SELECT COALESCE(sum(h.qty) FILTER (WHERE NOT h.until_returned), 0)::int AS booked,
         COALESCE(sum(h.qty) FILTER (WHERE h.until_returned), 0)::int AS out
    FROM capacity_holds h WHERE h.pool_key = 'item:' || i.id AND ${LIVE}
      AND (h.period @> COALESCE($${p}::timestamptz, now()) OR (h.until_returned AND lower(h.period) <= COALESCE($${p}::timestamptz, now())))
) held ON true`;

/**
 * The three numbers that have to be counted rather than read off the item row. Named once, used by
 * the item list and the dashboard alike, so the two cannot quietly disagree about what is free.
 *
 * `availableNow` is floored at zero: a vendor should never be shown "-4 chairs". The raw figure is
 * kept where it matters — `summary()` reports anything that went negative under `oversold` instead
 * of letting the floor hide it.
 */
export const DERIVED_STOCK = `held.booked AS "bookedQty", held.out AS "outQty",
  GREATEST(0, i.total_qty - i.damaged_qty - i.maintenance_qty - held.booked - held.out)::int AS "availableNow"`;

export interface StockMoveInput {
  action: StockAction;
  /** How many units move. Not used by `adjust`, which names the new total instead. */
  qty?: number;
  /** The counted total, for `adjust` only. */
  totalQty?: number;
  note?: string;
}

interface ItemStock {
  id: string;
  name: string;
  unit: string;
  total_qty: number;
  damaged_qty: number;
  maintenance_qty: number;
}

/** One bucket moving: what it was, what moved, what it became. */
interface Move {
  kind: (typeof MOVEMENT_KINDS)[number];
  bucket: 'total' | 'damaged' | 'maintenance';
  prev: number;
  next: number;
}

@Injectable()
export class StockService {
  constructor(private readonly db: Db) {}

  // ---------- moving stock by hand ----------

  /**
   * Applies one stock action and records it.
   *
   * Ownership is part of the row lock, not a check before it: the item is only found when it belongs
   * to this vendor, so another vendor's id is a 404 and there is no window between "may I?" and
   * "then do it". Anything that shrinks what is bookable takes the booking engine's own pool lock and
   * is refused if bookings already committed more than would be left — the same guard, and the same
   * wording, an edit has gone through since the item screen was built.
   */
  async move(vendorId: string, itemId: string, body: StockMoveInput, actorId: string) {
    await this.db.tx((client) => this.moveIn(client, vendorId, itemId, body, actorId));
  }

  /**
   * The same move, inside a transaction the caller already has.
   *
   * Phase E needs this: finishing a repair moves units out of the damaged bucket *and* closes the
   * report, and those two are one fact. Done in two transactions they can come apart — a report
   * marked repaired with the chairs still counted as broken, or the reverse. Composing them here
   * means the stock arithmetic, the locks and the ledger rows stay in this one place rather than
   * being written out a second time somewhere else.
   */
  async moveIn(client: Queryable, vendorId: string, itemId: string, body: StockMoveInput, actorId: string) {
    const note = body.note?.trim() || null;
    if (!note && (body.action === 'adjust' || body.action === 'write_off')) {
      throw bad('VALIDATION', body.action === 'adjust' ? 'Say what the recount found.' : 'Say why this stock is being written off.', { field: 'note' });
    }
    {
      const item = await this.db.one<ItemStock>(
        client,
        'SELECT id, name, unit, total_qty, damaged_qty, maintenance_qty FROM inventory_items WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL FOR UPDATE',
        [itemId, vendorId],
      );
      if (!item) throw new AppError('NOT_FOUND', 'Item not found.', HttpStatus.NOT_FOUND);

      const { total, damaged, maintenance, moves } = this.apply(item, body);

      // Nothing may fall below zero or overfill the item. The database says so too, but a 500 from a
      // violated CHECK is not an answer a vendor can act on.
      if (total < 0 || damaged < 0 || maintenance < 0) throw bad('VALIDATION', 'Stock cannot go below zero.', { field: 'qty' });
      if (total > MAX_STOCK) throw bad('VALIDATION', `Stock can be up to ${MAX_STOCK}.`, { field: 'qty' });
      if (damaged + maintenance > total) {
        throw bad('STOCK_SHORT', `Only ${total - item.damaged_qty - item.maintenance_qty} ${item.unit} are available to move.`,
          { available: Math.max(0, total - item.damaged_qty - item.maintenance_qty) }, HttpStatus.CONFLICT);
      }

      const usableBefore = item.total_qty - item.damaged_qty - item.maintenance_qty;
      const usableAfter = total - damaged - maintenance;
      if (usableAfter < usableBefore) {
        // The engine's lock, so no booking can be taken against stock this is about to remove.
        await lockPool(client, poolKey(itemId));
        const committed = await peakUsed(client, poolKey(itemId), new Date());
        if (usableAfter < committed) {
          throw bad('STOCK_COMMITTED',
            `${committed} ${committed === 1 ? 'unit is' : 'units are'} already booked or out at events. Keep at least ${committed} bookable.`,
            { committed, bookable: usableAfter }, HttpStatus.CONFLICT);
        }
      }

      await client.query(
        'UPDATE inventory_items SET total_qty = $2, damaged_qty = $3, maintenance_qty = $4, updated_at = now() WHERE id = $1',
        [itemId, total, damaged, maintenance],
      );
      for (const m of moves) {
        await client.query(
          `INSERT INTO inventory_movements (inventory_item_id, kind, qty, bucket, prev_qty, new_qty, note, actor_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [itemId, m.kind, Math.abs(m.next - m.prev), m.bucket, m.prev, m.next, note, actorId],
        );
      }
    }
  }

  /**
   * What each action means, as arithmetic. Pure, so the rules can be read in one place and the
   * guards above apply to all of them equally rather than each action inventing its own.
   *
   * A write-off is the one action that moves two numbers: units already counted as damaged leave
   * the yard for good. It stays a single ledger row — `bucket: 'total'` — because it is one
   * decision, and splitting it in two would make a history reader count the same units twice.
   */
  private apply(item: ItemStock, body: StockMoveInput) {
    const { total_qty: t, damaged_qty: d, maintenance_qty: m } = item;
    const qty = body.qty ?? 0;
    const row = (kind: Move['kind'], bucket: Move['bucket'], prev: number, next: number): Move[] => (prev === next ? [] : [{ kind, bucket, prev, next }]);

    switch (body.action) {
      case 'add':
        return { total: t + qty, damaged: d, maintenance: m, moves: row('added', 'total', t, t + qty) };
      case 'remove':
        // Removing stock that is already counted as broken would leave the damaged bucket pointing
        // at units that no longer exist; `write_off` is the action for that, and it says so.
        if (qty > t - d - m) {
          throw bad('STOCK_SHORT', `Only ${t - d - m} ${item.unit} are in working stock. Write off damaged stock instead.`,
            { available: t - d - m }, HttpStatus.CONFLICT);
        }
        return { total: t - qty, damaged: d, maintenance: m, moves: row('removed', 'total', t, t - qty) };
      case 'damage':
        return { total: t, damaged: d + qty, maintenance: m, moves: row('damaged', 'damaged', d, d + qty) };
      case 'repair':
        if (qty > d) throw bad('STOCK_SHORT', `Only ${d} ${item.unit} are marked damaged.`, { available: d }, HttpStatus.CONFLICT);
        return { total: t, damaged: d - qty, maintenance: m, moves: row('repaired', 'damaged', d, d - qty) };
      case 'maintenance':
        return { total: t, damaged: d, maintenance: m + qty, moves: row('maintenance', 'maintenance', m, m + qty) };
      case 'service':
        if (qty > m) throw bad('STOCK_SHORT', `Only ${m} ${item.unit} are out for cleaning or servicing.`, { available: m }, HttpStatus.CONFLICT);
        return { total: t, damaged: d, maintenance: m - qty, moves: row('serviced', 'maintenance', m, m - qty) };
      case 'write_off':
        if (qty > d) throw bad('STOCK_SHORT', `Only ${d} ${item.unit} are marked damaged. Mark stock damaged before writing it off.`, { available: d }, HttpStatus.CONFLICT);
        return { total: t - qty, damaged: d - qty, maintenance: m, moves: row('written_off', 'total', t, t - qty) };
      case 'adjust': {
        // A stocktake names the total it found. The buckets are untouched: a count of what is in the
        // yard says nothing about how many of them are broken.
        const next = body.totalQty!;
        return { total: next, damaged: d, maintenance: m, moves: row('adjusted', 'total', t, next) };
      }
    }
  }

  // ---------- the dashboard ----------

  /**
   * Every number on the vendor's stock screen in one request, computed in the database.
   *
   * It is one query over the vendor's items rather than a query per item, because a tent house with
   * two thousand of them would otherwise make two thousand round trips to draw one screen.
   */
  async summary(vendorId: string, on?: Date) {
    const { rows } = await this.db.query<{
      id: string; name: string; unit: string; minQty: number; isActive: boolean; condition: string;
      totalQty: number; damagedQty: number; maintenanceQty: number; bookedQty: number; outQty: number; availableNow: number;
      shortBy: number; peakAhead: number;
    }>(
      `SELECT i.id, i.name, i.unit, i.min_qty AS "minQty", i.is_active AS "isActive", i.condition,
              i.total_qty AS "totalQty", i.damaged_qty AS "damagedQty", i.maintenance_qty AS "maintenanceQty", ${DERIVED_STOCK},
              (i.total_qty - i.damaged_qty - i.maintenance_qty - held.booked - held.out)::int AS "shortBy",
              ahead.peak AS "peakAhead"
         FROM inventory_items i ${heldAt(2)} ${PEAK_AHEAD}
        WHERE i.vendor_id = $1 AND i.deleted_at IS NULL
        ORDER BY i.name`,
      [vendorId, on ?? null],
    );

    const totals = { items: rows.length, totalQty: 0, availableQty: 0, bookedQty: 0, outQty: 0, damagedQty: 0, maintenanceQty: 0, peakAheadQty: 0 };
    const lowStock = [];
    const attention = [];
    const oversold = [];
    const committedAhead = [];
    for (const r of rows) {
      totals.peakAheadQty += r.peakAhead;
      totals.totalQty += r.totalQty;
      totals.availableQty += r.availableNow;
      totals.bookedQty += r.bookedQty;
      totals.outQty += r.outQty;
      totals.damagedQty += r.damagedQty;
      totals.maintenanceQty += r.maintenanceQty;
      const row = { id: r.id, name: r.name, unit: r.unit, totalQty: r.totalQty, availableNow: r.availableNow, bookedQty: r.bookedQty,
        outQty: r.outQty, damagedQty: r.damagedQty, maintenanceQty: r.maintenanceQty };
      // "Low" means a customer cannot order even the smallest quantity this item sells in.
      if (r.isActive && r.availableNow < r.minQty) lowStock.push({ ...row, minQty: r.minQty });
      if (r.damagedQty || r.maintenanceQty || r.condition === 'needs_repair') attention.push({ ...row, condition: r.condition });
      // Clamping `availableNow` at zero keeps the screen sane; it must not also hide this.
      if (r.shortBy < 0) oversold.push({ ...row, shortBy: -r.shortBy });
      // What is promised ahead, which the five "as of now" numbers say nothing about: a yard with
      // every chair booked for next Saturday looks completely free today, and is not.
      if (r.peakAhead > 0) {
        const usable = r.totalQty - r.damagedQty - r.maintenanceQty;
        committedAhead.push({ ...row, peakCommitted: r.peakAhead, spareAtPeak: Math.max(0, usable - r.peakAhead) });
      }
    }

    const committed = totals.bookedQty + totals.outQty;
    const usableQty = totals.totalQty - totals.damagedQty - totals.maintenanceQty;
    return {
      /** The moment these five numbers describe; they are only ever true of one. */
      asOf: (on ?? new Date()).toISOString(),
      totals: {
        ...totals,
        /** Of the stock that exists, how much is earning at that moment. */
        utilisationPercent: totals.totalQty ? Math.round((committed / totals.totalQty) * 100) : 0,
        /** Of the stock that could earn, how much is doing so (damaged and maintenance excluded). */
        usableQty,
        /** Of what could earn, how much is promised at the busiest moment still to come. */
        peakAheadPercent: usableQty ? Math.round((totals.peakAheadQty / usableQty) * 100) : 0,
      },
      lowStock,
      attention,
      oversold,
      committedAhead,
      recent: await this.recent(vendorId),
    };
  }

  /** The vendor's last stock movements across every item, for the dashboard's activity strip. */
  private async recent(vendorId: string, limit = 10) {
    const { rows } = await this.db.query(
      `SELECT m.id::text, m.kind, m.qty, m.bucket, m.prev_qty AS "prevQty", m.new_qty AS "newQty", m.note,
              m.booking_id AS "bookingId", m.created_at AS "at", i.id AS "itemId", i.name AS "itemName"
         FROM inventory_movements m JOIN inventory_items i ON i.id = m.inventory_item_id
        WHERE i.vendor_id = $1 ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
      [vendorId, limit],
    );
    return rows;
  }

  /**
   * How hard one item is working, and the most of it committed at any one moment in the next
   * quarter — the number that says whether buying more would be used.
   */
  async utilisation(vendorId: string, itemId: string) {
    const item = await this.db.one<{ total_qty: number; damaged_qty: number; maintenance_qty: number }>(
      this.db,
      'SELECT total_qty, damaged_qty, maintenance_qty FROM inventory_items WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL',
      [itemId, vendorId],
    );
    if (!item) throw new AppError('NOT_FOUND', 'Item not found.', HttpStatus.NOT_FOUND);
    const usable = item.total_qty - item.damaged_qty - item.maintenance_qty;
    const peak = await peakUsed(this.db, poolKey(itemId), new Date());
    const until = new Date(Date.now() + LOOKAHEAD_DAYS * 86_400_000);
    const b = await this.db.one<{ bookings: number; units: number }>(
      this.db,
      `SELECT count(DISTINCT h.booking_id)::int AS bookings, COALESCE(sum(h.qty), 0)::int AS units
         FROM capacity_holds h WHERE h.pool_key = $1 AND h.booking_id IS NOT NULL AND ${LIVE} AND upper(h.period) > now() AND lower(h.period) < $2`,
      [poolKey(itemId), until],
    );
    return {
      lookaheadDays: LOOKAHEAD_DAYS,
      usableQty: usable,
      /** The busiest moment from now on: never more than this is promised at once. */
      peakCommitted: peak,
      /** What is left even at that busiest moment — what the vendor can still safely sell. */
      spareAtPeak: Math.max(0, usable - peak),
      peakPercent: usable ? Math.round((peak / usable) * 100) : 0,
      upcomingBookings: b!.bookings,
      upcomingUnits: b!.units,
    };
  }

  // ---------- the history ----------

  /**
   * One item's whole story, newest first and paged.
   *
   * It reads two tables. `inventory_movements` holds what happened to the stock physically; the
   * engine's `capacity_holds` holds what bookings reserved and when they let go. Reservations are
   * *read* from the holds rather than copied into the ledger when they are made: a second copy
   * would be a second source of truth about what a booking is holding, and the first time the two
   * disagreed the engine would be right and the history would be lying.
   *
   * Paging is keyset, not OFFSET — `(at, id)` strictly before the cursor. A vendor scrolling back
   * through a year of movements never pays for the rows they have already read, and a movement
   * recorded mid-scroll cannot shift a page and hide a row.
   */
  async history(vendorId: string, itemId: string, opts: { limit?: number; cursor?: string } = {}) {
    const item = await this.db.one(this.db, 'SELECT 1 FROM inventory_items WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL', [itemId, vendorId]);
    if (!item) throw new AppError('NOT_FOUND', 'Item not found.', HttpStatus.NOT_FOUND);
    const limit = Math.min(Math.max(opts.limit ?? HISTORY_PAGE, 1), MAX_HISTORY_PAGE);
    const cursor = this.parseCursor(opts.cursor);

    const { rows } = await this.db.query<Record<string, unknown> & { at: Date; sortId: string }>(
      `WITH physical AS (
         SELECT m.created_at AS at, 'm' || m.id AS "sortId", m.kind, m.qty, m.bucket, m.prev_qty AS "prevQty", m.new_qty AS "newQty",
                m.note, m.booking_id AS "bookingId", m.actor_id AS "actorId"
           FROM inventory_movements m WHERE m.inventory_item_id = $1
       ), reserved AS (
         SELECT h.created_at AS at, 'r' || h.id AS "sortId",
                CASE WHEN h.booking_id IS NULL THEN 'blocked' ELSE 'reserved' END AS kind,
                h.qty, NULL::text AS bucket, NULL::int AS "prevQty", NULL::int AS "newQty",
                h.note, h.booking_id AS "bookingId", NULL::uuid AS "actorId"
           FROM capacity_holds h WHERE h.pool_key = $2
         UNION ALL
         SELECT h.released_at, 'x' || h.id, 'released', h.qty, NULL, NULL, NULL, h.note, h.booking_id, NULL
           FROM capacity_holds h WHERE h.pool_key = $2 AND h.released_at IS NOT NULL
         UNION ALL
         -- A hold that simply ran out is never written to again: it stops being live the moment
         -- expires_at passes, and the engine reads it that way everywhere. The history has to say
         -- so too, or stock would appear to be held by a booking that let go hours ago.
         SELECT h.expires_at, 'e' || h.id, 'hold_expired', h.qty, NULL, NULL, NULL, h.note, h.booking_id, NULL
           FROM capacity_holds h WHERE h.pool_key = $2 AND h.status = 'hold' AND h.expires_at <= now()
       )
       SELECT * FROM (SELECT * FROM physical UNION ALL SELECT * FROM reserved) x
        WHERE $3::timestamptz IS NULL OR (x.at, x."sortId") < ($3::timestamptz, $4::text)
        ORDER BY x.at DESC, x."sortId" DESC LIMIT $5`,
      [itemId, poolKey(itemId), cursor?.at ?? null, cursor?.id ?? null, limit + 1],
    );

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(({ sortId, ...r }) => ({ ...r, id: sortId }));
    const last = rows[items.length - 1];
    return {
      items,
      hasMore,
      nextCursor: hasMore && last ? `${last.at.toISOString()}|${last.sortId}` : null,
    };
  }

  /** A cursor is this server's own last row, so a malformed one is a bad request, not an empty page. */
  private parseCursor(cursor?: string) {
    if (!cursor) return null;
    const [at, id] = cursor.split('|');
    const when = new Date(at ?? '');
    if (!id || Number.isNaN(when.getTime())) throw bad('VALIDATION', 'That is not a page marker from this list.', { field: 'cursor' });
    return { at: when, id };
  }

  // ---------- the invariant, checkable from outside ----------

  /**
   * Items whose five numbers do not add up. Nothing should ever be here — the row lock, the pool
   * lock and the CHECK constraint are what keep it empty — which is exactly why it is worth being
   * able to ask. The tests assert it is empty after every kind of booking, dispatch and return.
   */
  async inconsistent(q: Queryable = this.db, vendorId?: string, on?: Date) {
    const { rows } = await q.query<{ id: string; name: string; totalQty: number; sum: number }>(
      `SELECT i.id, i.name, i.total_qty AS "totalQty",
              (GREATEST(0, i.total_qty - i.damaged_qty - i.maintenance_qty - held.booked - held.out)
                + held.booked + held.out + i.damaged_qty + i.maintenance_qty)::int AS sum
         FROM inventory_items i ${heldAt(2)}
        WHERE i.deleted_at IS NULL AND ($1::uuid IS NULL OR i.vendor_id = $1)
          AND i.total_qty <> GREATEST(0, i.total_qty - i.damaged_qty - i.maintenance_qty - held.booked - held.out)
                             + held.booked + held.out + i.damaged_qty + i.maintenance_qty`,
      [vendorId ?? null, on ?? null],
    );
    return rows;
  }
}
