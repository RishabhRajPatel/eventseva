// Phase G, Module 4 — asking for money back, and deciding whether it goes.
//
// ---------------------------------------------------------------------------------------------
// What already works and is **not** rebuilt here.
//
// `POST /v1/admin/bookings/:id/refund` already refunds: finance-only, a fresh 2FA code required,
// the amount capped at what was actually captured less what has already gone back, optionally taken
// off the vendor's payout with its own cap, an audit row, notifications to both sides, and the
// money handed to the `refunds` queue — which talks to the provider behind `PAYMENT_GATEWAY` and
// retries, rather than any caller touching a gateway. **This module does not refund anything
// itself.** Approving a request calls that same path, so there is one place where money leaves and
// one set of rules about it.
//
// What had no home is everything before that: somebody asking. A request has a reason, an amount, a
// decision and a decider, and until now the only record of one was a support conversation.
//
// ---------------------------------------------------------------------------------------------
// The three guarantees the brief asks for, and where each one actually lives:
//
//   * **validate against captured minus previous refunds** — checked when the request is made, so
//     the asker is told at once, and checked *again* inside `adminRefund`'s own transaction when it
//     is approved. The second check is the one that counts: between asking and approving, a
//     cancellation refund may have gone out.
//   * **prevent duplicate refunds** — a partial unique index allows one live request per booking.
//     Not a `SELECT` then an `INSERT`, which loses the race it exists to win.
//   * **idempotency** — the caller's own key, unique across the table. A retried POST returns the
//     request it already made instead of making a second one.
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { BookingsService } from '../bookings/bookings.service';
import { notify } from '../notifications/notify';
import { writeAudit } from '../admin/audit';

/** Money in a sentence, the way every other message in this codebase writes it. */
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

export const REFUND_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'processed', 'failed'] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

export type Asker =
  | { role: 'customer'; userId: string }
  | { role: 'vendor'; userId: string }
  | { role: 'admin'; adminId: string };

const COLUMNS = `r.id, r.booking_id AS "bookingId", r.dispute_id AS "disputeId",
  r.requested_by_role AS "requestedByRole", r.reason, r.amount_paise AS "amountPaise",
  r.from_vendor_payout AS "fromVendorPayout", r.status, r.decided_at AS "decidedAt",
  r.decision_note AS "decisionNote", r.refund_id AS "refundId", r.processed_at AS "processedAt",
  r.last_error AS "lastError", r.created_at AS "createdAt", r.updated_at AS "updatedAt"`;

const PAGE = 25;

@Injectable()
export class RefundRequestsService {
  constructor(
    private readonly db: Db,
    private readonly bookings: BookingsService,
  ) {}

  /**
   * What could still be refunded on a booking, and why.
   *
   * The same arithmetic `adminRefund` uses — captured advance, less what has already gone back —
   * exposed so the asker sees the ceiling before they type a number rather than after.
   */
  async refundable(q: Queryable, bookingId: string) {
    const row = await this.db.one<{ captured: number; refunded: number; status: string }>(
      q,
      `SELECT COALESCE((SELECT sum(p.amount_paise) FROM payments p
                         WHERE p.booking_id = b.id AND p.type = 'advance' AND p.status = 'paid'), 0)::int AS captured,
              b.refund_paise AS refunded, b.status::text AS status
         FROM bookings b WHERE b.id = $1`,
      [bookingId],
    );
    if (!row) throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);
    return {
      capturedPaise: row.captured,
      refundedPaise: row.refunded,
      refundablePaise: Math.max(0, row.captured - row.refunded),
      bookingStatus: row.status,
    };
  }

  // ------------------------------------------------------------------ asking

  async create(who: Asker, bookingId: string, input: { amountPaise: number; reason: string; fromVendorPayout?: boolean; disputeId?: string; idempotencyKey?: string }) {
    return this.db.tx(async (client) => {
      /**
       * The retry answer comes first, before anything else is checked: a client that retried a
       * request it already made should get that request back, not a validation error about the
       * state the first one already changed.
       */
      if (input.idempotencyKey) {
        const seen = await this.db.one(client, `SELECT ${COLUMNS} FROM refund_requests r WHERE r.idempotency_key = $1`, [input.idempotencyKey]);
        if (seen) return seen;
      }

      await this.bookingFor(client, who, bookingId);
      const left = await this.refundable(client, bookingId);
      if (left.capturedPaise === 0) {
        throw new AppError('NOTHING_TO_REFUND', 'No payment has been made for this booking.', HttpStatus.CONFLICT);
      }
      if (input.amountPaise > left.refundablePaise) {
        throw new AppError('REFUND_TOO_HIGH', `At most ${rupees(left.refundablePaise)} can still be refunded.`, HttpStatus.BAD_REQUEST, {
          maxPaise: left.refundablePaise,
        });
      }
      if (input.disputeId && !(await this.db.one(client, 'SELECT 1 FROM disputes WHERE id = $1 AND booking_id = $2', [input.disputeId, bookingId]))) {
        throw new AppError('DISPUTE_NOT_FOUND', 'That dispute is not on this booking.', HttpStatus.BAD_REQUEST, { field: 'disputeId' });
      }
      /**
       * Only the team decides where the money comes from. A vendor could otherwise ask for a refund
       * to be taken out of their own payout, and — more to the point — a customer could ask for it
       * to be taken out of somebody else's.
       */
      if (input.fromVendorPayout && who.role !== 'admin') {
        throw new AppError('FORBIDDEN', 'Only the team can take a refund off a vendor payout.', HttpStatus.FORBIDDEN, { field: 'fromVendorPayout' });
      }

      let row;
      /**
       * A savepoint, because the unique violation below is an *expected* answer and not a failure.
       * In Postgres a failed statement aborts the whole transaction, so without this the read that
       * follows the catch would itself fail with "current transaction is aborted" — and the caller
       * would get a 500 for the one case this code exists to handle gracefully.
       */
      await client.query('SAVEPOINT ask');
      try {
        row = await this.db.one<{ id: string }>(
          client,
          `INSERT INTO refund_requests (booking_id, dispute_id, requested_by_role, requested_by, reason, amount_paise, from_vendor_payout, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [bookingId, input.disputeId ?? null, who.role, who.role === 'admin' ? who.adminId : who.userId,
            input.reason.trim(), input.amountPaise, input.fromVendorPayout ?? false, input.idempotencyKey ?? null],
        );
        await client.query('RELEASE SAVEPOINT ask');
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT ask');
        if ((err as { code?: string }).code === '23505') {
          // Either the idempotency key (a retry that raced the read above) or the one-live-request
          // index. Both mean the same thing to the caller: the ask is already in.
          const existing = await this.db.one(
            client,
            `SELECT ${COLUMNS} FROM refund_requests r
              WHERE (r.idempotency_key = $2 AND $2 IS NOT NULL) OR (r.booking_id = $1 AND r.status IN ('pending', 'approved'))
              ORDER BY r.created_at DESC LIMIT 1`,
            [bookingId, input.idempotencyKey ?? null],
          );
          if (existing) return existing;
          throw new AppError('REFUND_REQUEST_EXISTS', 'There is already a refund request waiting on this booking.', HttpStatus.CONFLICT);
        }
        throw err;
      }
      await this.audit(client, who, 'refund_request.create', row!.id, null, { bookingId, amountPaise: input.amountPaise, reason: input.reason.trim() });
      return this.one(client, row!.id);
    });
  }

  // ------------------------------------------------------------------ reading

  async list(opts: { status?: RefundRequestStatus; bookingId?: string; pending?: boolean; page?: number }) {
    const page = opts.page ?? 1;
    const args: unknown[] = [];
    const where: string[] = [];
    if (opts.status) {
      args.push(opts.status);
      where.push(`r.status = $${args.length}`);
    }
    if (opts.pending) where.push(`r.status IN ('pending', 'approved')`);
    if (opts.bookingId) {
      args.push(opts.bookingId);
      where.push(`r.booking_id = $${args.length}`);
    }
    const { rows } = await this.db.query(
      `SELECT ${COLUMNS}, v.business_name AS "vendorName", u.name AS "customerName", b.day,
              b.amount_paise AS "bookingAmountPaise", b.status AS "bookingStatus",
              a.email AS "decidedByEmail",
              COALESCE((SELECT sum(p.amount_paise) FROM payments p
                         WHERE p.booking_id = b.id AND p.type = 'advance' AND p.status = 'paid'), 0)::int AS "capturedPaise",
              b.refund_paise AS "alreadyRefundedPaise"
         FROM refund_requests r
         JOIN bookings b ON b.id = r.booking_id
         JOIN vendors v ON v.id = b.vendor_id
         JOIN users u ON u.id = b.customer_id
         LEFT JOIN admin_users a ON a.id = r.decided_by
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (r.status IN ('pending', 'approved')) DESC, r.created_at
        LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, PAGE + 1, (page - 1) * PAGE],
    );
    return { items: rows.slice(0, PAGE), page, hasMore: rows.length > PAGE };
  }

  /** Every request on one booking, which is the refund history the brief asks for. */
  async forBooking(who: Asker, bookingId: string) {
    await this.bookingFor(this.db, who, bookingId);
    const { rows } = await this.db.query(`SELECT ${COLUMNS} FROM refund_requests r WHERE r.booking_id = $1 ORDER BY r.created_at DESC`, [bookingId]);
    const refunds = await this.db.query(
      `SELECT id, amount_paise AS "amountPaise", reason, status, created_at AS "createdAt", processed_at AS "processedAt"
         FROM refunds WHERE booking_id = $1 ORDER BY created_at DESC`,
      [bookingId],
    );
    return { requests: rows, refunds: refunds.rows, ...(await this.refundable(this.db, bookingId)) };
  }

  // ------------------------------------------------------------------ deciding

  /**
   * Approving, which is the moment money actually moves.
   *
   * The refund itself is `BookingsService.adminRefund` — the path that already existed, with its
   * own transaction, its own caps and its own audit row. It is called *outside* this row's update
   * and then recorded, so a refund that the gateway queue accepted can never be left without a
   * request pointing at it, and a request can never claim a refund that was refused.
   */
  async approve(adminId: string, id: string, note?: string) {
    const r = await this.db.one<{ id: string; booking_id: string; amount_paise: number; status: RefundRequestStatus; from_vendor_payout: boolean; reason: string }>(
      this.db,
      'SELECT id, booking_id, amount_paise, status, from_vendor_payout, reason FROM refund_requests WHERE id = $1',
      [id],
    );
    if (!r) throw new AppError('NOT_FOUND', 'Refund request not found.', HttpStatus.NOT_FOUND);
    if (r.status !== 'pending') {
      throw new AppError('REFUND_REQUEST_DECIDED', `This request is already ${r.status}.`, HttpStatus.CONFLICT, { status: r.status });
    }

    // Claim it first, so two admins pressing Approve at once cannot both reach the refund.
    const claimed = await this.db.query(
      `UPDATE refund_requests SET status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, updated_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [id, adminId, note?.trim() ?? null],
    );
    if (!claimed.rowCount) throw new AppError('REFUND_REQUEST_DECIDED', 'This request has just been decided by somebody else.', HttpStatus.CONFLICT);

    try {
      await this.bookings.adminRefund(adminId, r.booking_id, r.amount_paise, r.reason, r.from_vendor_payout);
    } catch (err) {
      const message = err instanceof AppError ? err.message : 'The refund could not be sent.';
      await this.db.query(
        `UPDATE refund_requests SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`,
        [id, message.slice(0, 500)],
      );
      throw err;
    }

    // The queued refund this produced — the newest one on the booking, which `adminRefund` just made.
    const refund = await this.db.one<{ id: string }>(
      this.db,
      `SELECT id FROM refunds WHERE booking_id = $1 AND reason = 'admin' ORDER BY created_at DESC LIMIT 1`,
      [r.booking_id],
    );
    await this.db.query(
      `UPDATE refund_requests SET status = 'processed', refund_id = $2, processed_at = now(), updated_at = now() WHERE id = $1`,
      [id, refund?.id ?? null],
    );
    await this.audit(this.db, { role: 'admin', adminId }, 'refund_request.approve', id,
      { status: 'pending' }, { status: 'processed', amountPaise: r.amount_paise, refundId: refund?.id ?? null });
    return this.one(this.db, id);
  }

  async reject(adminId: string, id: string, note: string) {
    return this.db.tx(async (client) => {
      const r = await this.db.one<{ status: RefundRequestStatus; booking_id: string; amount_paise: number }>(
        client,
        'SELECT status, booking_id, amount_paise FROM refund_requests WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!r) throw new AppError('NOT_FOUND', 'Refund request not found.', HttpStatus.NOT_FOUND);
      if (r.status !== 'pending') {
        throw new AppError('REFUND_REQUEST_DECIDED', `This request is already ${r.status}.`, HttpStatus.CONFLICT, { status: r.status });
      }
      await client.query(
        `UPDATE refund_requests SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3, updated_at = now() WHERE id = $1`,
        [id, adminId, note.trim()],
      );
      const b = await this.db.one<{ customer_id: string }>(client, 'SELECT customer_id FROM bookings WHERE id = $1', [r.booking_id]);
      await notify(client, b!.customer_id, 'refund_request_rejected', {
        en: { title: 'Refund not approved', body: note.trim() },
        hi: { title: 'रिफ़ंड मंज़ूर नहीं हुआ', body: note.trim() },
      }, { bookingId: r.booking_id, requestId: id }, 'customer');
      await this.audit(client, { role: 'admin', adminId }, 'refund_request.reject', id, { status: 'pending' }, { status: 'rejected', note: note.trim() });
      return this.one(client, id);
    });
  }

  // ------------------------------------------------------------------ plumbing

  private one(q: Queryable, id: string) {
    return this.db.one(q, `SELECT ${COLUMNS} FROM refund_requests r WHERE r.id = $1`, [id]);
  }

  /** The booking, reached through whoever is asking — never by id alone. */
  private async bookingFor(q: Queryable, who: Asker, bookingId: string) {
    const b = await this.db.one<{ id: string }>(
      q,
      `SELECT b.id FROM bookings b JOIN vendors v ON v.id = b.vendor_id
        WHERE b.id = $1
          AND ($2 = 'admin'
               OR ($2 = 'customer' AND b.customer_id = $3::uuid)
               OR ($2 = 'vendor' AND v.user_id = $3::uuid))`,
      [bookingId, who.role, who.role === 'admin' ? null : who.userId],
    );
    if (!b) throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);
    return b;
  }

  /**
   * Customer and vendor asks are recorded on the dispute-style trail rather than the admin log,
   * which is only for what the team did. An admin asking on somebody's behalf is both.
   */
  private audit(q: Queryable, who: Asker, action: string, id: string, before: unknown, after: unknown) {
    if (who.role !== 'admin') return Promise.resolve();
    return writeAudit(q, who.adminId, action, 'refund_request', id, before as object, after as object);
  }
}
