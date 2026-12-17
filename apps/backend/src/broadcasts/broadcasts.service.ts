// Phase H, Module 5 — announcements to many people at once.
//
// A broadcast is a **fan-out over the notification system that already exists**, not a second
// channel. Every announcement becomes one ordinary row in `notifications`, in the recipient's own
// language, and goes out through the same push dispatcher as a booking confirmation. That means
// the inbox, the unread badge, the language handling and the delivery retries all work without
// anything new being written, and a recipient sees announcements where they already look.
//
// ## The four things that stop this being dangerous
//
//   1. **Consent.** `users.announcements_opt_out` excludes a person from every broadcast, and from
//      nothing else. A vendor who has switched announcements off still hears that a customer booked
//      them, because that is the service they signed up for rather than a campaign.
//
//   2. **No duplicates, enforced rather than checked.** `broadcast_recipients` has a primary key of
//      (broadcast, user). A retry, a double-click, two admins pressing send at the same moment, a
//      send that crashed halfway — all of them converge on exactly one notification per person,
//      because the second insert is refused by the database rather than by a race we hope to win.
//
//   3. **A rate limit on campaigns**, not just on requests. A per-request limit does nothing about
//      the real failure here, which is six announcements in one afternoon teaching everybody to
//      ignore them.
//
//   4. **Content validation on the server.** Lengths, control characters and links — see
//      `checkContent`.
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { writeAudit } from '../admin/audit';

export const BROADCAST_STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export type Audience = 'customers' | 'vendors';

/**
 * How many announcements may go out in a rolling day, and how close together.
 *
 * Deliberately low. The constraint being protected is not the SMS bill — announcements are
 * in-app — it is attention: a product that announces something every hour is a product whose
 * announcements nobody reads, and that failure is permanent in a way a missed campaign is not.
 */
export const MAX_SENDS_PER_DAY = 5;
export const MIN_GAP_MINUTES = 10;

/** How many names a preview shows. Enough to recognise the audience, not enough to be a mailing list. */
const PREVIEW_NAMES = 5;

const PAGE = 25;

/** How many scheduled announcements one sweep will take on. Far above any real backlog. */
const DISPATCH_BATCH = 20;

/**
 * How late is too late. A server that was down over the weekend must not wake up and announce
 * that a sale ends today — a late announcement is worse than a missed one, and only the missed
 * one can be recovered by an admin pressing send.
 */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface BroadcastInput {
  titleEn: string;
  titleHi: string;
  bodyEn: string;
  bodyHi: string;
  audience: Audience;
  cityIds?: number[];
  categoryIds?: number[];
  scheduledAt?: string | null;
}

/**
 * What a message may contain.
 *
 * Length is checked by the database too, so a direct insert cannot get round it. The rest is here
 * because it is about meaning rather than shape:
 *
 *   * **Control and zero-width characters** are stripped-out rather than rejected — they arrive
 *     from copy-paste far more often than from an attacker, and silently fixing a pasted
 *     non-breaking space is kinder than refusing the form.
 *   * **Links must be https and there may be at most one.** A notification body is not a place for
 *     a link farm, and `http://` in a message from the platform teaches exactly the wrong habit to
 *     people who will later be phished.
 */
export function checkContent(text: string, field: string): string {
  const clean = text
    // C0 and C1 control characters, except the tab, newline and carriage return a multi-line
    // announcement legitimately contains.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    // Zero-width space, non-joiner, joiner and the byte-order mark: invisible, and in practice a
    // paste artefact rather than anything anybody typed.
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .trim();
  if (!clean) throw new AppError('VALIDATION', 'This cannot be empty.', HttpStatus.BAD_REQUEST, { field });
  const links = clean.match(/https?:\/\/\S+/gi) ?? [];
  if (links.length > 1) {
    throw new AppError('BROADCAST_LINKS', 'An announcement may contain at most one link.', HttpStatus.BAD_REQUEST, { field });
  }
  if (links.some((l) => !/^https:\/\//i.test(l))) {
    throw new AppError('BROADCAST_INSECURE_LINK', 'Links must start with https://.', HttpStatus.BAD_REQUEST, { field });
  }
  return clean;
}

@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(private readonly db: Db) {}

  /**
   * The audience, as SQL returning `user_id`.
   *
   * Customers and vendors are filtered on different cities on purpose: a customer's city is where
   * they live (`users.city_id`), a vendor's is where they work (`vendors.city_id`), and for a
   * vendor those are frequently not the same place. A campaign about a new category launching in
   * Jaipur should reach the people who will sell it there.
   *
   * A category means something different for each audience, and both readings are the useful one:
   * for vendors it is what they sell; for customers it is what they have booked.
   */
  private audienceSql(audience: Audience) {
    return audience === 'vendors'
      ? `SELECT DISTINCT v.user_id AS user_id
           FROM vendors v
          WHERE v.status = 'approved'
            AND (cardinality($1::int[]) = 0 OR v.city_id = ANY($1::int[]))
            AND (cardinality($2::int[]) = 0 OR v.category_id = ANY($2::int[]))`
      : `SELECT DISTINCT u.id AS user_id
           FROM users u
          WHERE (cardinality($1::int[]) = 0 OR u.city_id = ANY($1::int[]))
            AND (cardinality($2::int[]) = 0 OR EXISTS (
                  SELECT 1 FROM bookings b JOIN vendors bv ON bv.id = b.vendor_id
                   WHERE b.customer_id = u.id AND bv.category_id = ANY($2::int[])))`;
  }

  /** Everyone in the audience who may actually be sent to, after consent and account state. */
  private eligibleSql(audience: Audience) {
    return `SELECT u.id, u.language
              FROM users u
              JOIN (${this.audienceSql(audience)}) a ON a.user_id = u.id
             WHERE u.deleted_at IS NULL AND NOT u.is_blocked AND NOT u.announcements_opt_out`;
  }

  // ------------------------------------------------------------------ drafting

  async create(adminId: string, input: BroadcastInput) {
    const content = this.clean(input);
    return this.db.tx(async (client) => {
      await this.checkTargets(client, input);
      const row = await this.db.one<{ id: string }>(
        client,
        `INSERT INTO broadcasts (title_en, title_hi, body_en, body_hi, audience, city_ids, category_ids, status, scheduled_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [content.titleEn, content.titleHi, content.bodyEn, content.bodyHi, input.audience,
          input.cityIds ?? [], input.categoryIds ?? [],
          input.scheduledAt ? 'scheduled' : 'draft', input.scheduledAt ?? null, adminId],
      );
      await writeAudit(client, adminId, 'broadcast.create', 'broadcast', row!.id, null, { ...content, audience: input.audience });
      return row!.id;
    }).then((id) => this.get(id));
  }

  async update(adminId: string, id: string, input: Partial<BroadcastInput>) {
    await this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT * FROM broadcasts WHERE id = $1 FOR UPDATE`, [id]);
      if (!before) throw new AppError('NOT_FOUND', 'Announcement not found.', HttpStatus.NOT_FOUND);
      if (before.status !== 'draft' && before.status !== 'scheduled') {
        throw new AppError('BROADCAST_STATE', 'Only a draft or a scheduled announcement can be edited.', HttpStatus.CONFLICT);
      }
      await this.checkTargets(client, input);
      const content = {
        titleEn: input.titleEn !== undefined ? checkContent(input.titleEn, 'titleEn') : null,
        titleHi: input.titleHi !== undefined ? checkContent(input.titleHi, 'titleHi') : null,
        bodyEn: input.bodyEn !== undefined ? checkContent(input.bodyEn, 'bodyEn') : null,
        bodyHi: input.bodyHi !== undefined ? checkContent(input.bodyHi, 'bodyHi') : null,
      };
      await client.query(
        `UPDATE broadcasts SET title_en = COALESCE($2, title_en), title_hi = COALESCE($3, title_hi),
                body_en = COALESCE($4, body_en), body_hi = COALESCE($5, body_hi),
                audience = COALESCE($6, audience),
                city_ids = COALESCE($7, city_ids), category_ids = COALESCE($8, category_ids),
                scheduled_at = CASE WHEN $10 THEN $9::timestamptz ELSE scheduled_at END,
                status = CASE WHEN $10 THEN (CASE WHEN $9::timestamptz IS NULL THEN 'draft' ELSE 'scheduled' END) ELSE status END,
                updated_at = now()
          WHERE id = $1`,
        [id, content.titleEn, content.titleHi, content.bodyEn, content.bodyHi, input.audience ?? null,
          input.cityIds ?? null, input.categoryIds ?? null, input.scheduledAt ?? null, input.scheduledAt !== undefined],
      );
      const after = await this.db.one(client, `SELECT * FROM broadcasts WHERE id = $1`, [id]);
      await writeAudit(client, adminId, 'broadcast.update', 'broadcast', id, before, after);
    });
    return this.get(id);
  }

  async cancel(adminId: string, id: string) {
    await this.db.tx(async (client) => {
      const before = await this.db.one(client, `SELECT status FROM broadcasts WHERE id = $1 FOR UPDATE`, [id]);
      if (!before) throw new AppError('NOT_FOUND', 'Announcement not found.', HttpStatus.NOT_FOUND);
      if (before.status === 'sent') throw new AppError('BROADCAST_SENT', 'This has already gone out and cannot be taken back.', HttpStatus.CONFLICT);
      if (before.status === 'cancelled') return;
      await client.query(`UPDATE broadcasts SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
      await writeAudit(client, adminId, 'broadcast.cancel', 'broadcast', id, before, { status: 'cancelled' });
    });
    return this.get(id);
  }

  private clean(input: BroadcastInput) {
    return {
      titleEn: checkContent(input.titleEn, 'titleEn'),
      titleHi: checkContent(input.titleHi, 'titleHi'),
      bodyEn: checkContent(input.bodyEn, 'bodyEn'),
      bodyHi: checkContent(input.bodyHi, 'bodyHi'),
    };
  }

  /** Targets have to exist, or a campaign silently reaches nobody and nobody notices for a week. */
  private async checkTargets(q: Queryable, input: Partial<BroadcastInput>) {
    if (input.cityIds?.length) {
      const n = await this.db.one<{ n: number }>(q, 'SELECT count(*)::int AS n FROM cities WHERE id = ANY($1::int[])', [input.cityIds]);
      if (n!.n !== new Set(input.cityIds).size) throw new AppError('CITY_UNKNOWN', 'One of those cities does not exist.', HttpStatus.BAD_REQUEST);
    }
    if (input.categoryIds?.length) {
      const n = await this.db.one<{ n: number }>(q, 'SELECT count(*)::int AS n FROM categories WHERE id = ANY($1::int[])', [input.categoryIds]);
      if (n!.n !== new Set(input.categoryIds).size) throw new AppError('CATEGORY_UNKNOWN', 'One of those categories does not exist.', HttpStatus.BAD_REQUEST);
    }
  }

  // ------------------------------------------------------------------ preview

  /**
   * Who this would reach, how the message will read, and who it will miss.
   *
   * `optedOut` and `blocked` are shown on purpose. An admin looking at "reaches 1,840 of 2,000"
   * learns something true about the audience; one looking at "reaches 1,840" learns nothing and
   * may well assume it is everybody.
   */
  async preview(id: string) {
    const b = await this.row(id);
    const args = [b.city_ids, b.category_ids];

    const counts = await this.db.one<Record<string, string>>(
      this.db,
      `WITH audience AS (${this.audienceSql(b.audience)})
       SELECT count(*)::int AS matched,
              count(*) FILTER (WHERE u.deleted_at IS NULL AND NOT u.is_blocked AND NOT u.announcements_opt_out)::int AS reaches,
              count(*) FILTER (WHERE u.announcements_opt_out)::int AS "optedOut",
              count(*) FILTER (WHERE u.is_blocked)::int AS blocked,
              count(*) FILTER (WHERE u.deleted_at IS NOT NULL)::int AS deleted,
              count(*) FILTER (WHERE u.language = 'hi' AND u.deleted_at IS NULL AND NOT u.is_blocked AND NOT u.announcements_opt_out)::int AS hindi
         FROM audience a JOIN users u ON u.id = a.user_id`,
      args,
    );

    const sample = await this.db.query(
      `WITH eligible AS (${this.eligibleSql(b.audience)})
       SELECT u.name, u.language FROM eligible e JOIN users u ON u.id = e.id ORDER BY u.created_at DESC LIMIT ${PREVIEW_NAMES}`,
      args,
    );

    const already = await this.db.one<{ n: number }>(this.db, 'SELECT count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id = $1', [id]);

    return {
      id,
      audience: b.audience,
      counts: {
        matched: Number(counts!.matched),
        reaches: Number(counts!.reaches),
        optedOut: Number(counts!.optedOut),
        blocked: Number(counts!.blocked),
        deleted: Number(counts!.deleted),
        hindi: Number(counts!.hindi),
        english: Number(counts!.reaches) - Number(counts!.hindi),
        alreadySent: already!.n,
      },
      /** Exactly what each language will see, rendered from the stored text. */
      messages: {
        en: { title: b.title_en, body: b.body_en },
        hi: { title: b.title_hi, body: b.body_hi },
      },
      sample: sample.rows.map((r) => ({ name: r.name ?? '—', language: r.language })),
    };
  }

  // ------------------------------------------------------------------ sending

  /**
   * Sends it, once.
   *
   * The whole fan-out is a single statement inside a single transaction: pick the eligible
   * audience, write one notification each, record who received what, and — only if that all
   * commits — wake the push dispatcher. `pg_notify` is delivered by Postgres on commit, so a send
   * that rolls back never wakes anything and never half-delivers.
   *
   * The `ON CONFLICT DO NOTHING` on the recipients insert is what makes a second press of the
   * button a no-op rather than a second announcement.
   */
  async send(adminId: string, id: string) {
    await this.db.tx(async (client) => {
      const b = await this.db.one(client, `SELECT * FROM broadcasts WHERE id = $1 FOR UPDATE`, [id]);
      if (!b) throw new AppError('NOT_FOUND', 'Announcement not found.', HttpStatus.NOT_FOUND);
      if (b.status === 'sent') throw new AppError('BROADCAST_SENT', 'This has already gone out.', HttpStatus.CONFLICT);
      if (b.status === 'cancelled') throw new AppError('BROADCAST_STATE', 'This announcement was cancelled.', HttpStatus.CONFLICT);

      await this.checkRate(client);

      const { rows } = await client.query<{ sent: string }>(
        `WITH eligible AS (${this.eligibleSql(b.audience)}),
              fresh AS (
                SELECT e.id, e.language FROM eligible e
                 LEFT JOIN broadcast_recipients r ON r.broadcast_id = $3 AND r.user_id = e.id
                 WHERE r.user_id IS NULL
              ),
              ins AS (
                INSERT INTO notifications (user_id, kind, title, body, data, app)
                SELECT f.id, 'announcement',
                       CASE WHEN f.language = 'hi' THEN $4 ELSE $5 END,
                       CASE WHEN f.language = 'hi' THEN $6 ELSE $7 END,
                       jsonb_build_object('broadcastId', $3::text), $8
                  FROM fresh f
                RETURNING id, user_id
              ),
              rec AS (
                INSERT INTO broadcast_recipients (broadcast_id, user_id, notification_id)
                SELECT $3, ins.user_id, ins.id FROM ins
                ON CONFLICT DO NOTHING
                RETURNING user_id
              )
         SELECT count(*)::text AS sent FROM rec`,
        [b.city_ids, b.category_ids, id, b.title_hi, b.title_en, b.body_hi, b.body_en,
          b.audience === 'vendors' ? 'partner' : 'customer'],
      );
      const sent = Number(rows[0]?.sent ?? 0);

      const total = await this.db.one<{ n: number }>(client, 'SELECT count(*)::int AS n FROM broadcast_recipients WHERE broadcast_id = $1', [id]);
      await client.query(`UPDATE broadcasts SET status = 'sent', sent_at = now(), recipients = $2, updated_at = now() WHERE id = $1`, [id, total!.n]);
      await writeAudit(client, adminId, 'broadcast.send', 'broadcast', id, { status: b.status }, { status: 'sent', sent, recipients: total!.n });

      // One kick is enough: the dispatcher drains everything unpushed, in batches, and ignores the
      // payload. Postgres holds this until the transaction commits.
      if (sent) await client.query(`SELECT pg_notify('push', $1)`, [id]);
    });
    return this.get(id);
  }

  /**
   * Sends the announcements whose time has come. Called once per sweep.
   *
   * Until this existed a draft could carry a time, the row said `scheduled`, and **nothing ever
   * looked at it** — a person still had to press send, which made the date a note to themselves
   * rather than a schedule. `'sending'` was already in the status CHECK from the first migration
   * and unused; it is the claim.
   *
   * Three decisions worth stating, because each is a thing that could have gone another way:
   *
   * **Claimed, not scanned.** A row moves to `sending` in its own committed statement, with
   * `SKIP LOCKED`, so a second server's sweep steps over it instead of sending the same
   * announcement again. The `ON CONFLICT DO NOTHING` in `send` would have caught a duplicate
   * anyway; this stops two servers doing the work to discover that.
   *
   * **Whoever scheduled it, sent it.** The audit row names `created_by`, not the sweep. Nobody
   * else decided anything, and an audit log that attributes a campaign to "the system" loses the
   * only fact worth recording about it.
   *
   * **More than a day late is not sent.** A server that was down over the weekend must not wake up
   * and announce that a sale ends today. Those are cancelled with an audit row saying why, and an
   * admin who still wants them sends them deliberately. A late announcement is worse than a missed
   * one, and the missed one is recoverable.
   */
  async dispatchDue(now = new Date()): Promise<number> {
    const stale = new Date(now.getTime() - STALE_AFTER_MS);
    // Too late to be worth sending. Cancelled one at a time so each gets its own audit row.
    const { rows: late } = await this.db.query<{ id: string; created_by: string }>(
      `UPDATE broadcasts SET status = 'cancelled', updated_at = now()
        WHERE id IN (
          SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at <= $1
           ORDER BY scheduled_at FOR UPDATE SKIP LOCKED LIMIT $2
        ) RETURNING id, created_by`,
      [stale, DISPATCH_BATCH],
    );
    for (const b of late) {
      await this.db.tx((client) =>
        writeAudit(client, b.created_by, 'broadcast.cancel', 'broadcast', b.id,
          { status: 'scheduled' }, { status: 'cancelled', reason: 'missed its time by more than a day' }));
      this.logger.warn(`broadcast ${b.id} was more than ${STALE_AFTER_MS / 3_600_000}h late; cancelled rather than sent`);
    }

    const { rows: due } = await this.db.query<{ id: string; created_by: string }>(
      `UPDATE broadcasts SET status = 'sending', updated_at = now()
        WHERE id IN (
          SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at <= $1
           ORDER BY scheduled_at FOR UPDATE SKIP LOCKED LIMIT $2
        ) RETURNING id, created_by`,
      [now, DISPATCH_BATCH],
    );

    let sent = 0;
    for (const b of due) {
      try {
        await this.send(b.created_by, b.id);
        sent += 1;
      } catch (err) {
        // The commonest reason is the campaign rate limit, and a scheduled announcement that would
        // breach it should wait rather than be thrown away — so it goes back in the queue and the
        // next sweep tries again. It will be cancelled by the staleness rule above if it waits a
        // whole day, which is the right end for something nobody can find a slot for.
        await this.db.query(`UPDATE broadcasts SET status = 'scheduled', updated_at = now() WHERE id = $1 AND status = 'sending'`, [b.id]);
        this.logger.error(`scheduled broadcast ${b.id} not sent, will retry: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return sent;
  }

  /**
   * The campaign rate limit. Platform-wide rather than per-admin, because the thing being
   * protected is the recipient's attention and they do not care which admin sent it.
   */
  private async checkRate(q: Queryable) {
    const r = await this.db.one<{ today: number; last: string | null }>(
      q,
      `SELECT count(*) FILTER (WHERE sent_at > now() - interval '24 hours')::int AS today,
              max(sent_at)::text AS last
         FROM broadcasts WHERE status = 'sent'`,
    );
    if (r!.today >= MAX_SENDS_PER_DAY) {
      throw new AppError(
        'BROADCAST_RATE_LIMIT',
        `${MAX_SENDS_PER_DAY} announcements have already gone out today. Announcements people stop reading are worse than announcements they never got.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (r!.last && Date.now() - Date.parse(r!.last) < MIN_GAP_MINUTES * 60_000) {
      throw new AppError(
        'BROADCAST_TOO_SOON',
        `Another announcement went out less than ${MIN_GAP_MINUTES} minutes ago.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  // ------------------------------------------------------------------ reading

  private async row(id: string) {
    const b = await this.db.one(this.db, `SELECT * FROM broadcasts WHERE id = $1`, [id]);
    if (!b) throw new AppError('NOT_FOUND', 'Announcement not found.', HttpStatus.NOT_FOUND);
    return b;
  }

  async list(q: { status?: BroadcastStatus; audience?: Audience; page?: number }) {
    const page = q.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT b.id, b.title_en AS "titleEn", b.title_hi AS "titleHi", b.audience, b.status,
              b.city_ids AS "cityIds", b.category_ids AS "categoryIds",
              b.scheduled_at AS "scheduledAt", b.sent_at AS "sentAt", b.recipients,
              b.created_at AS "createdAt", a.email AS "createdByEmail"
         FROM broadcasts b LEFT JOIN admin_users a ON a.id = b.created_by
        WHERE ($1::text IS NULL OR b.status = $1) AND ($2::text IS NULL OR b.audience = $2)
        ORDER BY b.created_at DESC, b.id LIMIT $3 OFFSET $4`,
      [q.status ?? null, q.audience ?? null, PAGE + 1, (page - 1) * PAGE],
    );
    return { items: rows.slice(0, PAGE), page, hasMore: rows.length > PAGE };
  }

  async get(id: string) {
    const b = await this.row(id);
    const cities = await this.db.query('SELECT id, name FROM cities WHERE id = ANY($1::int[]) ORDER BY name', [b.city_ids]);
    const categories = await this.db.query('SELECT id, name_en AS name FROM categories WHERE id = ANY($1::int[]) ORDER BY name_en', [b.category_ids]);
    return {
      id: b.id,
      titleEn: b.title_en,
      titleHi: b.title_hi,
      bodyEn: b.body_en,
      bodyHi: b.body_hi,
      audience: b.audience,
      status: b.status,
      cityIds: b.city_ids,
      categoryIds: b.category_ids,
      cities: cities.rows,
      categories: categories.rows,
      scheduledAt: b.scheduled_at,
      sentAt: b.sent_at,
      recipients: b.recipients,
      createdAt: b.created_at,
      updatedAt: b.updated_at,
    };
  }

  /**
   * Delivery results: who it went to and whether the phone was reached.
   *
   * "Delivered" here means the push left this server — `notifications.pushed_at`. Whether a phone
   * with a dead token actually showed it is not something this system can observe, and claiming
   * otherwise in a column called "delivered" would be the kind of number that gets quoted later.
   */
  async recipients(id: string, page = 1) {
    await this.row(id);
    const { rows } = await this.db.query(
      `SELECT r.user_id AS "userId", u.name, u.language, r.created_at AS "createdAt",
              n.pushed_at AS "pushedAt", n.read_at AS "readAt"
         FROM broadcast_recipients r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN notifications n ON n.id = r.notification_id
        WHERE r.broadcast_id = $1
        ORDER BY r.created_at, r.user_id
        LIMIT $2 OFFSET $3`,
      [id, PAGE + 1, (page - 1) * PAGE],
    );
    const totals = await this.db.one<Record<string, number>>(
      this.db,
      `SELECT count(*)::int AS total,
              count(n.pushed_at)::int AS pushed,
              count(n.read_at)::int AS read
         FROM broadcast_recipients r LEFT JOIN notifications n ON n.id = r.notification_id
        WHERE r.broadcast_id = $1`,
      [id],
    );
    return { items: rows.slice(0, PAGE), page, hasMore: rows.length > PAGE, totals };
  }
}
