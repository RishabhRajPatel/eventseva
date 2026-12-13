// Phase H, Module 1 — fraud detection: the detector, the queue and the investigation.
//
// The rules themselves, their weights and the reasoning behind both live in `risk.rules.ts`. This
// file is the machinery around them: run each rule, record what fired, add up a score, and — above
// one documented threshold — ask a person to look.
//
// **The only automatic consequence in this file is a row in a queue.** Nothing here blocks,
// suspends, cancels, holds or refuses anything. That is a deliberate boundary, not an omission: a
// rule-based score built on thresholds nobody has yet validated against real fraud is a reason for
// a human to look, and acting on it automatically would make every tuning mistake into somebody's
// cancelled wedding.
import { HttpStatus, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppError } from '../common/errors';
import { CONFIG, type AppConfig } from '../config';
import { Db, Queryable } from '../db/db.service';
import { writeAudit } from '../admin/audit';
import { bandFor, REVIEW_AT, RISK_RULES, ruleByName, SCORE_CAP, SIGNAL_LIFETIME_DAYS, type SubjectKind } from './risk.rules';

export const CASE_STATUSES = ['open', 'investigating', 'cleared', 'action_taken'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** Which moves a case allows from where. A closed case reopens only by being investigated again. */
const ALLOWED_FROM: Record<CaseStatus, CaseStatus[]> = {
  open: ['open'],
  investigating: ['open', 'investigating'],
  cleared: ['open', 'investigating'],
  action_taken: ['open', 'investigating'],
};

const PAGE = 25;

export interface ScanResult {
  /**
   * Where every rule's window ends. There is no single `from`: each rule looks back its own
   * distance — a day for the OTP rule, a month for vendor cancellations — so one start date for
   * the whole scan would be a number that is wrong for seven of the eight.
   */
  to: string;
  /** Signals counting towards a score for a subject already at or above the review threshold. */
  signalsFound: number;
  signalsNew: number;
  casesOpened: number;
  byRule: { rule: string; windowHours: number; from: string; subjects: number }[];
}

@Injectable()
export class RiskService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Risk');
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Hourly, on the same switch as every other background sweep — so a test run, which sets the
   * sweep to 0, never has a detector firing underneath its assertions.
   */
  onModuleInit() {
    if (this.config.bookingSweepSec > 0) {
      this.timer = setInterval(() => {
        if (this.running) return;
        this.running = this.scan()
          .catch((err) => this.logger.error(`scan failed: ${String(err)}`))
          .finally(() => {
            this.running = undefined;
          });
      }, 3_600_000);
    }
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  // ------------------------------------------------------------------ the detector

  /**
   * Runs every rule and records what fired.
   *
   * **Idempotent by construction.** The window *start* is pinned to the top of the current hour
   * minus the rule's reach, and `risk_signals_once` is unique on (subject, rule, window start).
   * Running the detector twice in one hour therefore inserts nothing the second time — which
   * matters, because a score that grows every time somebody presses a button is not a score.
   *
   * The window **end is `now()`**, not the top of the hour. An earlier version pinned both ends to
   * the hour boundary, which was tidier and silently wrong: everything that had happened since the
   * boundary fell outside the half-open range, so a scan could never see the hour it was running
   * in. The fifty-first failed payment of the morning would not appear until the clock struck.
   *
   * The remaining cost is the other way round: the first scan in an hour wins, and a threshold
   * crossed at minute 50 waits for the next hour. For a queue a person works through once or twice
   * a day, that is the right trade; counting the same behaviour twice would not be.
   */
  async scan(): Promise<ScanResult> {
    const byRule: ScanResult['byRule'] = [];
    let signalsFound = 0;
    let signalsNew = 0;

    const bounds = await this.db.one<{ bucket: string; now: string }>(
      this.db,
      `SELECT date_trunc('hour', now()) AS bucket, now() AS now`,
    );
    const bucket = bounds!.bucket;
    const to = bounds!.now;

    for (const rule of RISK_RULES) {
      // Pinned to the hour bucket, so the same hour's second scan is a no-op.
      const windowFrom = new Date(new Date(bucket).getTime() - rule.windowHours * 3_600_000);
      const { rows } = await this.db.query<{ subject_id: string; evidence: object }>(
        `WITH hit AS (${rule.sql})
         INSERT INTO risk_signals (subject_kind, subject_id, rule, score, severity, window_from, window_to, evidence)
         SELECT $3, hit.subject_id, $4, $5, $6, $1, $2, hit.evidence FROM hit
         ON CONFLICT (subject_kind, subject_id, rule, window_from) DO NOTHING
         RETURNING subject_id, evidence`,
        [windowFrom, to, rule.subject, rule.rule, rule.score, rule.severity],
      );
      signalsNew += rows.length;
      byRule.push({ rule: rule.rule, windowHours: rule.windowHours, from: windowFrom.toISOString(), subjects: rows.length });
    }

    // Everything still counting towards a score, whether inserted just now or earlier.
    const live = await this.db.query<{ subject_kind: SubjectKind; subject_id: string; score: string; signals: string }>(
      `SELECT subject_kind, subject_id, LEAST(sum(score), $2)::int AS score, count(*)::int AS signals
         FROM risk_signals
        WHERE created_at >= now() - make_interval(days => $1)
        GROUP BY subject_kind, subject_id
       HAVING LEAST(sum(score), $2) >= $3`,
      [SIGNAL_LIFETIME_DAYS, SCORE_CAP, REVIEW_AT],
    );
    signalsFound = live.rows.reduce((n, r) => n + Number(r.signals), 0);

    let casesOpened = 0;
    for (const subject of live.rows) {
      if (await this.openCase(subject.subject_kind, subject.subject_id, Number(subject.score))) casesOpened++;
    }

    return { to: new Date(to).toISOString(), signalsFound, signalsNew, casesOpened, byRule };
  }

  /**
   * Opens a case for a subject that has crossed the threshold, and attaches the evidence.
   *
   * Returns false when one is already live. `risk_cases_one_live_per_subject` is what actually
   * guarantees that — two detector runs racing each other both reach the INSERT, and exactly one
   * wins. The read beforehand is only there to keep the common path off the error handler.
   */
  private async openCase(kind: SubjectKind, subjectId: string, score: number): Promise<boolean> {
    return this.db.tx(async (client) => {
      const live = await this.db.one(client, `SELECT id FROM risk_cases WHERE subject_kind = $1 AND subject_id = $2 AND closed_at IS NULL`, [kind, subjectId]);
      let caseId: string;
      /**
       * Whether *this* call created the case — which is not the same as "there was none when I
       * looked". Three overlapping scans all find nothing, all try to insert, and one wins; if the
       * answer came from the read, all three would report opening a case and the panel would tell
       * an admin that three investigations had started when one had.
       */
      let opened = false;
      if (live) {
        caseId = live.id;
      } else {
        await client.query('SAVEPOINT open_case');
        try {
          const row = await this.db.one<{ id: string }>(
            client,
            `INSERT INTO risk_cases (subject_kind, subject_id, score, band) VALUES ($1, $2, $3, $4) RETURNING id`,
            [kind, subjectId, score, bandFor(score)],
          );
          caseId = row!.id;
          opened = true;
          await client.query(
            `INSERT INTO risk_case_events (case_id, event, note, data) VALUES ($1, 'opened', NULL, $2)`,
            [caseId, { score, band: bandFor(score), by: 'detector' }],
          );
        } catch (err) {
          // Another run won the race; join its case rather than failing the whole scan.
          if ((err as { code?: string }).code !== '23505') throw err;
          await client.query('ROLLBACK TO SAVEPOINT open_case');
          const other = await this.db.one(client, `SELECT id FROM risk_cases WHERE subject_kind = $1 AND subject_id = $2 AND closed_at IS NULL`, [kind, subjectId]);
          if (!other) throw err;
          caseId = other.id;
        }
      }

      // Attach any live signal not already claimed by a case. `risk_case_signals_one_case` means a
      // signal belongs to at most one investigation, so evidence is never counted twice.
      await client.query(
        `INSERT INTO risk_case_signals (case_id, signal_id)
         SELECT $1, s.id FROM risk_signals s
          WHERE s.subject_kind = $2 AND s.subject_id = $3 AND s.created_at >= now() - make_interval(days => $4)
         ON CONFLICT DO NOTHING`,
        [caseId, kind, subjectId, SIGNAL_LIFETIME_DAYS],
      );
      return opened;
    });
  }

  // ------------------------------------------------------------------ reading

  /**
   * The suspicious-activity list: every subject with live signals, highest score first.
   *
   * Deliberately **not** limited to subjects above the review threshold. A customer sitting on 25
   * points has not been accused of anything and nobody is asked to look at them, but somebody
   * investigating a related account should be able to see that they exist.
   */
  async subjects(q: { kind?: SubjectKind; minScore?: number; page?: number }) {
    const page = q.page ?? 1;
    const { rows } = await this.db.query(
      `WITH scored AS (
         SELECT subject_kind, subject_id, LEAST(sum(score), $1)::int AS score, count(*)::int AS signals,
                max(created_at) AS "lastSignalAt", array_agg(DISTINCT rule) AS rules
           FROM risk_signals
          WHERE created_at >= now() - make_interval(days => $2)
            AND ($3::text IS NULL OR subject_kind = $3)
          GROUP BY subject_kind, subject_id
         HAVING LEAST(sum(score), $1) >= $4
       )
       SELECT s.subject_kind AS "subjectKind", s.subject_id AS "subjectId", s.score, s.signals,
              s."lastSignalAt", s.rules,
              CASE WHEN s.subject_kind = 'user' THEN u.name ELSE v.business_name END AS "subjectName",
              c.id AS "caseId", c.status AS "caseStatus"
         FROM scored s
         LEFT JOIN users u ON s.subject_kind = 'user' AND u.id = s.subject_id
         LEFT JOIN vendors v ON s.subject_kind = 'vendor' AND v.id = s.subject_id
         LEFT JOIN risk_cases c ON c.subject_kind = s.subject_kind AND c.subject_id = s.subject_id AND c.closed_at IS NULL
        -- subject_id last: without a unique tiebreaker the order of equal scores is undefined,
        -- and OFFSET paging then shows one subject twice and another never.
        ORDER BY s.score DESC, s."lastSignalAt" DESC, s.subject_id
        LIMIT $5 OFFSET $6`,
      [SCORE_CAP, SIGNAL_LIFETIME_DAYS, q.kind ?? null, q.minScore ?? 0, PAGE + 1, (page - 1) * PAGE],
    );
    return {
      items: rows.slice(0, PAGE).map((r) => ({ ...r, band: bandFor(r.score) })),
      page,
      hasMore: rows.length > PAGE,
      reviewAt: REVIEW_AT,
    };
  }

  /** The alert history: individual signals, newest first. */
  async signals(q: { kind?: SubjectKind; subjectId?: string; rule?: string; page?: number }) {
    const page = q.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT s.id, s.subject_kind AS "subjectKind", s.subject_id AS "subjectId", s.rule, s.score, s.severity,
              s.window_from AS "windowFrom", s.window_to AS "windowTo", s.evidence, s.created_at AS "createdAt",
              CASE WHEN s.subject_kind = 'user' THEN u.name ELSE v.business_name END AS "subjectName",
              cs.case_id AS "caseId"
         FROM risk_signals s
         LEFT JOIN users u ON s.subject_kind = 'user' AND u.id = s.subject_id
         LEFT JOIN vendors v ON s.subject_kind = 'vendor' AND v.id = s.subject_id
         LEFT JOIN risk_case_signals cs ON cs.signal_id = s.id
        WHERE ($1::text IS NULL OR s.subject_kind = $1)
          AND ($2::uuid IS NULL OR s.subject_id = $2)
          AND ($3::text IS NULL OR s.rule = $3)
        ORDER BY s.id DESC LIMIT $4 OFFSET $5`,
      [q.kind ?? null, q.subjectId ?? null, q.rule ?? null, PAGE + 1, (page - 1) * PAGE],
    );
    return {
      items: rows.slice(0, PAGE).map((r) => ({ ...r, label: ruleByName(r.rule)?.label ?? r.rule })),
      page,
      hasMore: rows.length > PAGE,
    };
  }

  async cases(q: { status?: CaseStatus; kind?: SubjectKind; assignedTo?: string; live?: boolean; page?: number }) {
    const page = q.page ?? 1;
    const { rows } = await this.db.query(
      `SELECT c.id, c.subject_kind AS "subjectKind", c.subject_id AS "subjectId", c.score, c.band, c.status,
              c.assigned_to AS "assignedTo", a.email AS "assignedToEmail",
              c.opened_at AS "openedAt", c.closed_at AS "closedAt", c.resolution,
              CASE WHEN c.subject_kind = 'user' THEN u.name ELSE v.business_name END AS "subjectName",
              (SELECT count(*)::int FROM risk_case_signals s WHERE s.case_id = c.id) AS signals
         FROM risk_cases c
         LEFT JOIN admin_users a ON a.id = c.assigned_to
         LEFT JOIN users u ON c.subject_kind = 'user' AND u.id = c.subject_id
         LEFT JOIN vendors v ON c.subject_kind = 'vendor' AND v.id = c.subject_id
        WHERE ($1::text IS NULL OR c.status = $1)
          AND ($2::text IS NULL OR c.subject_kind = $2)
          AND ($3::uuid IS NULL OR c.assigned_to = $3)
          AND ($4::boolean IS NOT TRUE OR c.closed_at IS NULL)
        ORDER BY (c.closed_at IS NULL) DESC, c.score DESC, c.opened_at, c.id
        LIMIT $5 OFFSET $6`,
      [q.status ?? null, q.kind ?? null, q.assignedTo ?? null, q.live ?? null, PAGE + 1, (page - 1) * PAGE],
    );
    return { items: rows.slice(0, PAGE), page, hasMore: rows.length > PAGE };
  }

  /**
   * One case: the subject, every signal that led to it, and the whole history.
   *
   * The subject block carries a name and an id and nothing else. A reviewer who needs to telephone
   * the customer opens the customer — where support already has the number and where reading it is
   * itself a role-checked act. Copying it here would put personal data in front of a wider audience
   * for no gain, which is exactly what the brief asks this module to avoid.
   */
  async caseFile(id: string) {
    const c = await this.db.one(
      this.db,
      `SELECT c.id, c.subject_kind AS "subjectKind", c.subject_id AS "subjectId", c.score, c.band, c.status,
              c.assigned_to AS "assignedTo", a.email AS "assignedToEmail",
              c.opened_at AS "openedAt", c.closed_at AS "closedAt", c.closed_by AS "closedBy",
              cb.email AS "closedByEmail", c.resolution
         FROM risk_cases c
         LEFT JOIN admin_users a ON a.id = c.assigned_to
         LEFT JOIN admin_users cb ON cb.id = c.closed_by
        WHERE c.id = $1`,
      [id],
    );
    if (!c) throw new AppError('NOT_FOUND', 'Case not found.', HttpStatus.NOT_FOUND);

    const subject =
      c.subjectKind === 'user'
        ? await this.db.one(
            this.db,
            `SELECT u.id, u.name, u.is_blocked AS "isBlocked", u.created_at AS "createdAt", ci.name AS city,
                    (SELECT count(*)::int FROM bookings b WHERE b.customer_id = u.id) AS bookings
               FROM users u LEFT JOIN cities ci ON ci.id = u.city_id WHERE u.id = $1`,
            [c.subjectId],
          )
        : await this.db.one(
            this.db,
            `SELECT v.id, v.business_name AS name, v.status, v.created_at AS "createdAt", ci.name AS city,
                    cat.name_en AS category,
                    (SELECT count(*)::int FROM bookings b WHERE b.vendor_id = v.id) AS bookings
               FROM vendors v LEFT JOIN cities ci ON ci.id = v.city_id LEFT JOIN categories cat ON cat.id = v.category_id
              WHERE v.id = $1`,
            [c.subjectId],
          );

    const signals = await this.db.query(
      `SELECT s.id, s.rule, s.score, s.severity, s.window_from AS "windowFrom", s.window_to AS "windowTo",
              s.evidence, s.created_at AS "createdAt"
         FROM risk_case_signals cs JOIN risk_signals s ON s.id = cs.signal_id
        WHERE cs.case_id = $1 ORDER BY s.created_at DESC, s.id DESC`,
      [id],
    );
    const events = await this.db.query(
      `SELECT e.id, e.event, e.note, e.data, e.created_at AS "createdAt", a.email AS "adminEmail"
         FROM risk_case_events e LEFT JOIN admin_users a ON a.id = e.admin_id
        WHERE e.case_id = $1 ORDER BY e.id`,
      [id],
    );

    return {
      ...c,
      subject,
      signals: signals.rows.map((s) => {
        const r = ruleByName(s.rule);
        return { ...s, label: r?.label ?? s.rule, fires: r?.fires ?? null };
      }),
      events: events.rows,
    };
  }

  /** The catalogue itself, so the panel can explain a score instead of just printing one. */
  rules() {
    return {
      reviewAt: REVIEW_AT,
      scoreCap: SCORE_CAP,
      lifetimeDays: SIGNAL_LIFETIME_DAYS,
      rules: RISK_RULES.map((r) => ({
        rule: r.rule,
        label: r.label,
        subject: r.subject,
        severity: r.severity,
        score: r.score,
        windowHours: r.windowHours,
        fires: r.fires,
      })),
    };
  }

  // ------------------------------------------------------------------ the investigation

  private async move(
    adminId: string,
    id: string,
    to: CaseStatus,
    event: string,
    note: string | null,
    extra: (client: Queryable, current: { status: CaseStatus }) => Promise<void> = async () => {},
  ) {
    const caseId = await this.db.tx(async (client) => {
      const row = await this.db.one<{ status: CaseStatus; subject_kind: string; subject_id: string }>(
        client,
        `SELECT status, subject_kind, subject_id FROM risk_cases WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!row) throw new AppError('NOT_FOUND', 'Case not found.', HttpStatus.NOT_FOUND);
      if (!ALLOWED_FROM[to].includes(row.status)) {
        throw new AppError('RISK_CASE_STATE', `A ${row.status.replace('_', ' ')} case cannot be ${event}.`, HttpStatus.CONFLICT);
      }
      await extra(client, row);
      const closing = to === 'cleared' || to === 'action_taken';
      await client.query(
        `UPDATE risk_cases SET status = $2,
                closed_at = CASE WHEN $3 THEN now() ELSE closed_at END,
                closed_by = CASE WHEN $3 THEN $4::uuid ELSE closed_by END,
                resolution = CASE WHEN $3 THEN $5 ELSE resolution END
          WHERE id = $1`,
        [id, to, closing, adminId, note],
      );
      await client.query(`INSERT INTO risk_case_events (case_id, admin_id, event, note) VALUES ($1, $2, $3, $4)`, [id, adminId, event, note]);
      await writeAudit(client, adminId, `risk.${event}`, 'risk_case', id, { status: row.status }, { status: to, note });
      return id;
    });
    return this.caseFile(caseId);
  }

  async assign(adminId: string, id: string, to: string) {
    await this.db.tx(async (client) => {
      const target = await this.db.one(client, `SELECT id FROM admin_users WHERE id = $1 AND is_active`, [to]);
      if (!target) throw new AppError('NOT_FOUND', 'Admin not found.', HttpStatus.NOT_FOUND);
      const row = await this.db.one(client, `UPDATE risk_cases SET assigned_to = $2 WHERE id = $1 AND closed_at IS NULL RETURNING id`, [id, to]);
      if (!row) throw new AppError('NOT_FOUND', 'Case not found or already closed.', HttpStatus.NOT_FOUND);
      await client.query(`INSERT INTO risk_case_events (case_id, admin_id, event, data) VALUES ($1, $2, 'assigned', $3)`, [id, adminId, { to }]);
      await writeAudit(client, adminId, 'risk.assign', 'risk_case', id, null, { assignedTo: to });
    });
    return this.caseFile(id);
  }

  async note(adminId: string, id: string, note: string) {
    await this.db.tx(async (client) => {
      const row = await this.db.one(client, `SELECT id FROM risk_cases WHERE id = $1`, [id]);
      if (!row) throw new AppError('NOT_FOUND', 'Case not found.', HttpStatus.NOT_FOUND);
      await client.query(`INSERT INTO risk_case_events (case_id, admin_id, event, note) VALUES ($1, $2, 'note', $3)`, [id, adminId, note]);
    });
    return this.caseFile(id);
  }

  investigate(adminId: string, id: string) {
    return this.move(adminId, id, 'investigating', 'investigating', null);
  }

  /** "I looked, and there is nothing here." The signals stay on the record; the case closes. */
  clear(adminId: string, id: string, note: string) {
    return this.move(adminId, id, 'cleared', 'cleared', note);
  }

  /**
   * "I looked, and I acted."
   *
   * This **records** a decision; it does not carry it out. Blocking a customer and suspending a
   * vendor each have their own route, their own role and their own step-up, and a risk case cannot
   * reach either — which is what keeps a tuning mistake in a threshold from becoming an account
   * closure nobody chose.
   */
  actionTaken(adminId: string, id: string, note: string) {
    return this.move(adminId, id, 'action_taken', 'action_taken', note);
  }
}
