// Phase G, Module 3 — the case file for an argument about a booking.
//
// ---------------------------------------------------------------------------------------------
// What this is *not*: a second place for money.
//
// Two kinds of argument already existed and already hold their own amounts — a `booking_charges`
// row the customer marked `disputed`, and a Phase E `damage_reports` row somebody escalated. A
// dispute **points at** one of those rather than copying it, so there is still exactly one number
// per argument and no chance of the two disagreeing. Deciding a dispute records a decision; it does
// not move money. Money moves through the paths that already move it — a refund (Module 4), a
// waived charge, an admin decision on a damage report — each of which has its own authorization,
// its own caps and its own audit row.
//
// ---------------------------------------------------------------------------------------------
// The lifecycle, exactly as the brief states it:
//
//     OPEN → UNDER_REVIEW → RESOLVED / REJECTED / ESCALATED
//
// and ESCALATED is a stop on the way rather than an end: whoever it was escalated to still has to
// resolve or reject it. Reopening a finished case is possible and is recorded as `reopened`, because
// the alternative is a second case file for the same argument.
//
// ---------------------------------------------------------------------------------------------
// The history is append-only and the database enforces it. "Maintain immutable decision history" is
// not something a service can promise — a service is one UPDATE away from breaking it — so
// `dispute_events` and `dispute_evidence` raise on UPDATE and DELETE. The current status on
// `disputes` is a cache of the last `status_changed` row; the row is the record.
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { notify } from '../notifications/notify';
import { writeAudit } from '../admin/audit';
import { RefundRequestsService } from '../refunds/refund-requests.service';

export const DISPUTE_STATUSES = ['open', 'under_review', 'resolved', 'rejected', 'escalated'] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];
export const DISPUTE_KINDS = ['charge', 'damage', 'service', 'payment', 'other'] as const;
export type DisputeKind = (typeof DISPUTE_KINDS)[number];
export const DISPUTE_DECISIONS = ['customer', 'vendor', 'split', 'no_fault'] as const;
export type DisputeDecision = (typeof DISPUTE_DECISIONS)[number];

/** Still being argued about. The admin queue is exactly these. */
export const LIVE: DisputeStatus[] = ['open', 'under_review', 'escalated'];
/** Which statuses each move may start from. A move that is not here is refused, not ignored. */
const ALLOWED_FROM: Record<string, DisputeStatus[]> = {
  review: ['open', 'escalated'],
  escalate: ['open', 'under_review'],
  resolve: ['open', 'under_review', 'escalated'],
  reject: ['open', 'under_review', 'escalated'],
  reopen: ['resolved', 'rejected'],
};

export type Who =
  | { role: 'customer'; userId: string }
  | { role: 'vendor'; userId: string }
  | { role: 'admin'; adminId: string };

const DISPUTE_COLUMNS = `d.id, d.booking_id AS "bookingId", d.kind, d.charge_id AS "chargeId",
  d.damage_report_id AS "damageReportId", d.raised_by_role AS "raisedByRole", d.subject, d.details,
  d.amount_paise AS "amountPaise", d.status, d.assigned_to AS "assignedTo", d.decision,
  d.decision_note AS "decisionNote", d.resolved_at AS "resolvedAt",
  d.created_at AS "createdAt", d.updated_at AS "updatedAt"`;

const PAGE = 25;

@Injectable()
export class DisputesService {
  private readonly logger = new Logger(DisputesService.name);

  constructor(
    private readonly db: Db,
    private readonly refunds: RefundRequestsService,
  ) {}

  // ------------------------------------------------------------------ opening

  /**
   * Raising one.
   *
   * The booking is reached through the raiser: a customer's own booking, a vendor's own booking, or
   * — for an admin — any of them. A customer who guesses another customer's booking id gets the
   * same answer as one who invents a uuid, because telling those apart tells them the other exists.
   */
  async open(who: Who, bookingId: string, input: { kind: DisputeKind; subject: string; details: string; amountPaise?: number; chargeId?: string; damageReportId?: string }) {
    /**
     * The read is deliberately **after** the transaction, not inside it: `get` goes through the
     * pool, so a call from inside an open transaction would be a different connection looking for
     * a row that has not been committed yet — and would answer "not found" for something that was
     * just created. Every method below returns the id from its transaction and reads afterwards.
     */
    const id = await this.db.tx(async (client) => {
      const b = await this.bookingFor(client, who, bookingId);

      if (input.chargeId) {
        const c = await this.db.one(client, 'SELECT 1 FROM booking_charges WHERE id = $1 AND booking_id = $2', [input.chargeId, bookingId]);
        if (!c) throw new AppError('CHARGE_NOT_FOUND', 'That charge is not on this booking.', HttpStatus.BAD_REQUEST, { field: 'chargeId' });
      }
      if (input.damageReportId) {
        const r = await this.db.one(client, 'SELECT 1 FROM damage_reports WHERE id = $1 AND booking_id = $2', [input.damageReportId, bookingId]);
        if (!r) throw new AppError('REPORT_NOT_FOUND', 'That report is not on this booking.', HttpStatus.BAD_REQUEST, { field: 'damageReportId' });
      }

      let row;
      try {
        row = await this.db.one<{ id: string }>(
          client,
          `INSERT INTO disputes (booking_id, kind, charge_id, damage_report_id, raised_by_role, raised_by, subject, details, amount_paise)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [bookingId, input.kind, input.chargeId ?? null, input.damageReportId ?? null, who.role,
            who.role === 'admin' ? who.adminId : who.userId, input.subject.trim(), input.details.trim(), input.amountPaise ?? null],
        );
      } catch (err) {
        // The partial unique indexes: one live case per charge and per damage report. Two files for
        // one argument is two answers to one question.
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('DISPUTE_EXISTS', 'There is already an open dispute about this.', HttpStatus.CONFLICT);
        }
        throw err;
      }
      await this.log(client, row!.id, 'opened', who, null, { kind: input.kind, subject: input.subject.trim() });
      // The other side hears about it at once: an argument nobody was told about cannot be answered.
      await this.tellOtherSide(client, b, who, 'dispute_opened', {
        en: { title: 'A dispute was raised', body: `${input.subject.trim()} — open the booking to reply.` },
        hi: { title: 'विवाद दर्ज हुआ', body: `${input.subject.trim()} — जवाब देने के लिए बुकिंग खोलें।` },
      }, bookingId);
      return row!.id;
    });
    return this.get(who, id);
  }

  // ------------------------------------------------------------------ reading

  /** The admin queue, filtered. Open cases come oldest first, because the oldest has waited longest. */
  async list(opts: { status?: DisputeStatus; kind?: DisputeKind; assignedTo?: string; bookingId?: string; live?: boolean; page?: number }) {
    const page = opts.page ?? 1;
    const args: unknown[] = [];
    const where: string[] = [];
    if (opts.status) {
      args.push(opts.status);
      where.push(`d.status = $${args.length}`);
    }
    if (opts.live) where.push(`d.status = ANY('{open,under_review,escalated}')`);
    if (opts.kind) {
      args.push(opts.kind);
      where.push(`d.kind = $${args.length}`);
    }
    if (opts.assignedTo) {
      args.push(opts.assignedTo);
      where.push(`d.assigned_to = $${args.length}`);
    }
    if (opts.bookingId) {
      args.push(opts.bookingId);
      where.push(`d.booking_id = $${args.length}`);
    }
    const { rows } = await this.db.query(
      `SELECT ${DISPUTE_COLUMNS}, v.business_name AS "vendorName", u.name AS "customerName", b.day,
              b.amount_paise AS "bookingAmountPaise", b.status AS "bookingStatus",
              a.email AS "assignedToEmail",
              (SELECT count(*)::int FROM dispute_evidence e WHERE e.dispute_id = d.id) AS "evidenceCount"
         FROM disputes d
         JOIN bookings b ON b.id = d.booking_id
         JOIN vendors v ON v.id = b.vendor_id
         JOIN users u ON u.id = b.customer_id
         LEFT JOIN admin_users a ON a.id = d.assigned_to
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (d.status = ANY('{open,under_review,escalated}')) DESC, d.created_at
        LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, PAGE + 1, (page - 1) * PAGE],
    );
    return { items: rows.slice(0, PAGE), page, hasMore: rows.length > PAGE };
  }

  /**
   * One case, with the booking it is about and everything attached to it.
   *
   * `internal` events are the admin's own working notes and are stripped for anybody else — the
   * filter is in the query, not in the caller, so a new route cannot forget it.
   */
  async get(who: Who, id: string) {
    const d = await this.db.one(
      this.db,
      `SELECT ${DISPUTE_COLUMNS}, b.vendor_id AS "vendorId", b.customer_id AS "customerId",
              v.business_name AS "vendorName", v.user_id AS "vendorUserId", u.name AS "customerName",
              b.day, b.amount_paise AS "bookingAmountPaise", b.advance_paise AS "bookingAdvancePaise",
              b.status AS "bookingStatus", b.booking_type AS "bookingType", e.title AS "eventTitle"
         FROM disputes d
         JOIN bookings b ON b.id = d.booking_id
         JOIN vendors v ON v.id = b.vendor_id
         JOIN users u ON u.id = b.customer_id
         JOIN events e ON e.id = b.event_id
        WHERE d.id = $1`,
      [id],
    );
    if (!d || !this.maySee(who, d)) throw new AppError('DISPUTE_NOT_FOUND', 'This dispute is not available.', HttpStatus.NOT_FOUND);

    const isAdmin = who.role === 'admin';
    const events = await this.db.query(
      `SELECT id, event, actor_role AS "actorRole", internal, note, data, created_at AS "createdAt"
         FROM dispute_events WHERE dispute_id = $1 ${isAdmin ? '' : 'AND NOT internal'} ORDER BY id`,
      [id],
    );
    const evidence = await this.db.query(
      `SELECT id, role, photo_id AS "photoId", note, created_at AS "createdAt"
         FROM dispute_evidence WHERE dispute_id = $1 ORDER BY created_at`,
      [id],
    );
    const { vendorUserId: _v, customerId: _c, ...rest } = d as Record<string, unknown>;
    return { ...rest, events: events.rows, evidence: evidence.rows };
  }

  // ------------------------------------------------------------------ working on one

  /** Picking a case up. Only an admin, and only one of them at a time. */
  async assign(adminId: string, id: string, toAdminId: string) {
    await this.db.tx(async (client) => {
      const d = await this.lock(client, id);
      if (!(await this.db.one(client, 'SELECT 1 FROM admin_users WHERE id = $1 AND is_active', [toAdminId]))) {
        throw new AppError('ADMIN_NOT_FOUND', 'That admin is not available.', HttpStatus.BAD_REQUEST, { field: 'adminId' });
      }
      await client.query('UPDATE disputes SET assigned_to = $2, updated_at = now() WHERE id = $1', [id, toAdminId]);
      await this.log(client, id, 'assigned', { role: 'admin', adminId }, null, { assignedTo: toAdminId, from: d.assigned_to });
      await this.audit(client, adminId, 'dispute.assign', id, { assignedTo: d.assigned_to }, { assignedTo: toAdminId });
    });
    return this.get({ role: 'admin', adminId }, id);
  }

  /** A note on the case. `internal` ones are admin-only and neither party ever sees them. */
  async note(who: Who, id: string, text: string, internal = false) {
    await this.db.tx(async (client) => {
      const d = await this.lock(client, id);
      if (internal && who.role !== 'admin') throw new AppError('FORBIDDEN', 'Only the team can write internal notes.', HttpStatus.FORBIDDEN);
      await this.assertParty(client, who, d);
      await this.log(client, id, 'note', who, text.trim(), {}, internal);
      await client.query('UPDATE disputes SET updated_at = now() WHERE id = $1', [id]);
    });
    return this.get(who, id);
  }

  /** Asking one side for more. Recorded on the case *and* sent to them, or it is not a request. */
  async requestEvidence(adminId: string, id: string, from: 'customer' | 'vendor', note: string) {
    await this.db.tx(async (client) => {
      const d = await this.lock(client, id);
      const b = await this.db.one<{ customer_id: string; vendor_user_id: string }>(
        client,
        'SELECT b.customer_id, v.user_id AS vendor_user_id FROM bookings b JOIN vendors v ON v.id = b.vendor_id WHERE b.id = $1',
        [d.booking_id],
      );
      await this.log(client, id, 'evidence_requested', { role: 'admin', adminId }, note.trim(), { from });
      if (d.status === 'open') await this.move(client, id, d.status, 'under_review', { role: 'admin', adminId }, null);
      await client.query('UPDATE disputes SET updated_at = now() WHERE id = $1', [id]);
      await notify(client, from === 'customer' ? b!.customer_id : b!.vendor_user_id, 'dispute_evidence_requested', {
        en: { title: 'More information needed', body: note.trim() },
        hi: { title: 'और जानकारी चाहिए', body: note.trim() },
      }, { disputeId: id, bookingId: d.booking_id }, from === 'customer' ? 'customer' : 'partner');
      await this.audit(client, adminId, 'dispute.request_evidence', id, null, { from, note: note.trim() });
    });
    return this.get({ role: 'admin', adminId }, id);
  }

  /** Evidence from either side, or from the team. Append-only: added, never replaced. */
  async addEvidence(who: Who, id: string, body: { photoIds?: string[]; note?: string }) {
    await this.db.tx(async (client) => {
      const d = await this.lock(client, id);
      await this.assertParty(client, who, d);
      if (!LIVE.includes(d.status)) {
        throw new AppError('DISPUTE_CLOSED', 'This dispute has been decided; nothing more can be added.', HttpStatus.CONFLICT, { status: d.status });
      }
      const photos = body.photoIds ?? [];
      const note = body.note?.trim() || null;
      if (!photos.length && !note) throw new AppError('VALIDATION', 'Add a photo or write something.', HttpStatus.BAD_REQUEST, { field: 'photoIds' });
      const by = who.role === 'admin' ? who.adminId : who.userId;
      if (photos.length) {
        for (let i = 0; i < photos.length; i += 1) {
          await client.query(
            `INSERT INTO dispute_evidence (dispute_id, role, photo_id, note, uploaded_by) VALUES ($1, $2, $3, $4, $5)`,
            [id, who.role, photos[i], i === 0 ? note : null, by],
          );
        }
      } else {
        await client.query(`INSERT INTO dispute_evidence (dispute_id, role, note, uploaded_by) VALUES ($1, $2, $3, $4)`, [id, who.role, note, by]);
      }
      await this.log(client, id, 'evidence_added', who, note, { photos: photos.length });
      await client.query('UPDATE disputes SET updated_at = now() WHERE id = $1', [id]);
    });
    return this.get(who, id);
  }

  // ------------------------------------------------------------------ deciding

  async review(adminId: string, id: string) {
    return this.change(adminId, id, 'review', 'under_review', null, null);
  }

  async escalate(adminId: string, id: string, note: string) {
    return this.change(adminId, id, 'escalate', 'escalated', null, note);
  }

  /**
   * The outcome: which way it went, and why, in words that go on the record for good.
   *
   * **Deciding for the customer now raises the refund request too.** The rule at the top of this
   * file still holds — this does not move money. A refund *request* is an ask sitting in finance's
   * queue, with its own approval, its own 2FA and its own cap; what has changed is that nobody has
   * to remember to go and type it. "Somebody still raises the refund" was true, and the somebody
   * was a person who had just finished deciding the case and had no prompt to do it.
   *
   * Only `customer`. A `split` decision has no amount this code could derive — half of what, and
   * rounded which way — and inventing one would be worse than the admin raising it themselves.
   *
   * The ask is **separate from the decision's transaction** on purpose: a dispute on a booking
   * that was never paid has nothing to refund, and that must not undo a decision somebody made.
   * What happened is reported back rather than swallowed.
   */
  async resolve(adminId: string, id: string, decision: DisputeDecision, note: string) {
    const dispute = await this.change(adminId, id, 'resolve', 'resolved', decision, note);
    if (decision !== 'customer') return dispute;

    const d = await this.db.one<{ booking_id: string; amount_paise: number | null; subject: string }>(
      this.db,
      'SELECT booking_id, amount_paise, subject FROM disputes WHERE id = $1',
      [id],
    );
    if (!d?.amount_paise) return { ...dispute, refundRequest: null, refundNote: 'no_amount' };

    try {
      const request = await this.refunds.create({ role: 'admin', adminId }, d.booking_id, {
        amountPaise: d.amount_paise,
        reason: `Dispute decided for the customer: ${d.subject}`,
        disputeId: id,
        // Deciding the same case twice must not ask twice. `create` answers a repeated key with the
        // request that already exists rather than a second one.
        idempotencyKey: `dispute:${id}`,
      });
      return { ...dispute, refundRequest: request, refundNote: null };
    } catch (err) {
      // Nothing captured, or more already refunded than this asks for. The decision stands; the
      // reason is handed back so the panel can say it rather than quietly showing no request.
      const code = err instanceof AppError ? err.code : 'REFUND_REQUEST_FAILED';
      this.logger.warn(`dispute ${id} decided for the customer but no refund was raised: ${code}`);
      return { ...dispute, refundRequest: null, refundNote: code };
    }
  }

  /** "There was nothing in this." Also an outcome, and also recorded. */
  async reject(adminId: string, id: string, note: string) {
    return this.change(adminId, id, 'reject', 'rejected', null, note);
  }

  /** A decided case can be opened again — which is better than a second file for one argument. */
  async reopen(adminId: string, id: string, note: string) {
    return this.change(adminId, id, 'reopen', 'under_review', null, note);
  }

  private async change(adminId: string, id: string, move: keyof typeof ALLOWED_FROM, to: DisputeStatus, decision: DisputeDecision | null, note: string | null) {
    await this.db.tx(async (client) => {
      const d = await this.lock(client, id);
      if (!ALLOWED_FROM[move].includes(d.status)) {
        throw new AppError('DISPUTE_BAD_STATUS', `This dispute is ${d.status.replace('_', ' ')}, so that cannot be done.`, HttpStatus.CONFLICT, { status: d.status });
      }
      await this.move(client, id, d.status, to, { role: 'admin', adminId }, decision, note);
      await this.audit(client, adminId, `dispute.${move}`, id, { status: d.status, decision: d.decision }, { status: to, decision, note });

      if (to === 'resolved' || to === 'rejected') {
        const b = await this.db.one<{ customer_id: string; vendor_user_id: string }>(
          client,
          'SELECT b.customer_id, v.user_id AS vendor_user_id FROM bookings b JOIN vendors v ON v.id = b.vendor_id WHERE b.id = $1',
          [d.booking_id],
        );
        const body = note?.trim() || 'Open the booking to see the decision.';
        // Both sides are told, and told the same thing. A decision one party hears about first is
        // a decision the other finds out about from a balance.
        for (const [userId, app] of [[b!.customer_id, 'customer'], [b!.vendor_user_id, 'partner']] as const) {
          await notify(client, userId, 'dispute_decided', {
            en: { title: to === 'resolved' ? 'Dispute decided' : 'Dispute closed', body },
            hi: { title: to === 'resolved' ? 'विवाद का फ़ैसला' : 'विवाद बंद हुआ', body },
          }, { disputeId: id, bookingId: d.booking_id }, app);
        }
      }
    });
    return this.get({ role: 'admin', adminId }, id);
  }

  /** The status change and the row that records it, in one statement each and one transaction. */
  private async move(q: Queryable, id: string, from: DisputeStatus, to: DisputeStatus, who: Who, decision: DisputeDecision | null, note: string | null = null) {
    const done = to === 'resolved' || to === 'rejected';
    await q.query(
      `UPDATE disputes SET status = $2, decision = COALESCE($3, decision), decision_note = COALESCE($4, decision_note),
              resolved_at = CASE WHEN $5 THEN now() ELSE NULL END,
              resolved_by = CASE WHEN $5 THEN $6::uuid ELSE NULL END,
              updated_at = now()
        WHERE id = $1`,
      [id, to, decision, note?.trim() ?? null, done, who.role === 'admin' ? who.adminId : null],
    );
    const event = to === 'escalated' ? 'escalated' : to === 'under_review' && from !== 'open' ? 'reopened' : done ? 'decided' : 'status_changed';
    await this.log(q, id, event, who, note?.trim() ?? null, { from, to, ...(decision ? { decision } : {}) });
  }

  // ------------------------------------------------------------------ plumbing

  private async lock(q: Queryable, id: string) {
    const d = await this.db.one<{ id: string; booking_id: string; status: DisputeStatus; assigned_to: string | null; decision: string | null }>(
      q,
      'SELECT id, booking_id, status, assigned_to, decision FROM disputes WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (!d) throw new AppError('DISPUTE_NOT_FOUND', 'This dispute is not available.', HttpStatus.NOT_FOUND);
    return d;
  }

  /** The booking, reached through whoever is asking — never by id alone. */
  private async bookingFor(q: Queryable, who: Who, bookingId: string) {
    const b = await this.db.one<{ id: string; customer_id: string; vendor_id: string; vendor_user_id: string }>(
      q,
      `SELECT b.id, b.customer_id, b.vendor_id, v.user_id AS vendor_user_id
         FROM bookings b JOIN vendors v ON v.id = b.vendor_id
        WHERE b.id = $1
          AND ($2 = 'admin'
               OR ($2 = 'customer' AND b.customer_id = $3::uuid)
               OR ($2 = 'vendor' AND v.user_id = $3::uuid))`,
      [bookingId, who.role, who.role === 'admin' ? null : who.userId],
    );
    if (!b) throw new AppError('BOOKING_NOT_FOUND', 'Booking not found.', HttpStatus.NOT_FOUND);
    return b;
  }

  private async assertParty(q: Queryable, who: Who, d: { booking_id: string }) {
    if (who.role === 'admin') return;
    await this.bookingFor(q, who, d.booking_id);
  }

  private maySee(who: Who, d: Record<string, unknown>) {
    if (who.role === 'admin') return true;
    if (who.role === 'customer') return d.customerId === who.userId;
    return d.vendorUserId === who.userId;
  }

  private async tellOtherSide(q: Queryable, b: { customer_id: string; vendor_user_id: string }, who: Who, kind: string, text: { en: { title: string; body: string }; hi: { title: string; body: string } }, bookingId: string) {
    if (who.role === 'customer') return notify(q, b.vendor_user_id, kind, text, { bookingId }, 'partner');
    if (who.role === 'vendor') return notify(q, b.customer_id, kind, text, { bookingId }, 'customer');
    // Opened by the team: both sides hear.
    await notify(q, b.customer_id, kind, text, { bookingId }, 'customer');
    await notify(q, b.vendor_user_id, kind, text, { bookingId }, 'partner');
  }

  private log(q: Queryable, id: string, event: string, who: Who, note: string | null, data: object, internal = false) {
    return q.query(
      `INSERT INTO dispute_events (dispute_id, event, actor_id, actor_role, internal, note, data) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, event, who.role === 'admin' ? who.adminId : who.userId, who.role, internal, note, data],
    );
  }

  private audit(q: Queryable, adminId: string, action: string, id: string, before: unknown, after: unknown) {
    return writeAudit(q, adminId, action, 'dispute', id, before as object, after as object);
  }
}
