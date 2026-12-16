// Phase G, Module 2 — what EventSeva charges, and which rule said so.
//
// ---------------------------------------------------------------------------------------------
// Before this, there was one commission number for the whole platform (`platform_settings`), and
// changing it changed what every future booking paid. Three things are added here and nothing else
// about the money moves:
//
//   * **scope** — a rate can belong to the platform, to a category, or to one vendor. The most
//     specific rule wins: vendor, then category, then platform.
//   * **a period** — every rule has an `effective_from` and an optional `effective_to`, and the
//     database refuses two overlapping rules for the same target, so "which rate applied on the
//     3rd of March" is a lookup and not a judgement.
//   * **a record on the booking** — `bookings.commission_rule_id`, written once at creation.
//
// ---------------------------------------------------------------------------------------------
// THE RULE THAT MATTERS MOST: a rate change never moves money that has already been taken.
//
// That was already half-true — `bookings.commission_paise` is written when the booking is made and
// nothing re-reads a rate afterwards — and it is made completely true here in two ways:
//
//   1. the rule is resolved **once**, when the booking is created, and its id is stored;
//   2. the one path that re-prices a booking afterwards (an add-on approved, a quote filled in,
//      before any payment) re-uses *that stored rule* rather than resolving again. A rule published
//      this morning cannot reach a booking taken last night, even one still being edited.
//
// A booking taken before this phase has no rule to point at. `commission_rule_id` is null for those
// and the fallback below prices them exactly as they were priced then — from `platform_settings`.
// Inventing a rule for them would be a worse record than none.
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { Db, Queryable } from '../db/db.service';
import { SettingsService } from '../admin/settings.service';
import { writeAudit } from '../admin/audit';

export const COMMISSION_SCOPES = ['platform', 'category', 'vendor'] as const;
export type CommissionScope = (typeof COMMISSION_SCOPES)[number];
export const COMMISSION_KINDS = ['percent', 'fixed'] as const;
export type CommissionKind = (typeof COMMISSION_KINDS)[number];

/** ₹10 lakh on one booking, the same ceiling every other money column in this codebase uses. */
export const MAX_FIXED_PAISE = 100_000_000;

export interface CommissionRate {
  /** Null when no rule covered this booking and `platform_settings` priced it. */
  ruleId: string | null;
  kind: CommissionKind;
  percent: number;
  fixedPaise: number;
  /** Where the rate came from, for the "why was I charged this" answer. */
  scope: CommissionScope;
}

export interface CommissionRuleInput {
  scope: CommissionScope;
  categoryId?: number | null;
  vendorId?: string | null;
  kind: CommissionKind;
  percent?: number;
  fixedPaise?: number;
  effectiveFrom?: string;
  effectiveTo?: string | null;
  note?: string;
}

const RULE_COLUMNS = `r.id, r.scope, r.category_id AS "categoryId", r.vendor_id AS "vendorId", r.kind,
  r.percent::float AS percent, r.fixed_paise AS "fixedPaise",
  r.effective_from AS "effectiveFrom", r.effective_to AS "effectiveTo", r.note,
  r.created_by AS "createdBy", r.created_at AS "createdAt"`;

/** How specific a rule is, so the most specific one wins without the caller thinking about it. */
const PRECEDENCE = `CASE r.scope WHEN 'vendor' THEN 3 WHEN 'category' THEN 2 ELSE 1 END`;

@Injectable()
export class CommissionService {
  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The rate for one booking at one instant.
   *
   * One query: every rule that could apply to this vendor — their own, their category's, and the
   * platform's — restricted to the ones covering `at`, ordered by how specific they are. Because
   * the database refuses overlapping rules for one target, at most one row can come back per
   * scope, so "order by specificity, take the first" is exact rather than a best guess.
   */
  async rateFor(q: Queryable, opts: { vendorId: string; categoryId: number; at?: Date }): Promise<CommissionRate> {
    const at = opts.at ?? new Date();
    const row = await this.db.one<{ id: string; scope: CommissionScope; kind: CommissionKind; percent: number | null; fixedPaise: number | null }>(
      q,
      `SELECT r.id, r.scope, r.kind, r.percent::float AS percent, r.fixed_paise AS "fixedPaise"
         FROM commission_rules r
        WHERE r.effective_from <= $3 AND (r.effective_to IS NULL OR r.effective_to > $3)
          AND (r.scope = 'platform'
               OR (r.scope = 'category' AND r.category_id = $2)
               OR (r.scope = 'vendor' AND r.vendor_id = $1))
        ORDER BY ${PRECEDENCE} DESC
        LIMIT 1`,
      [opts.vendorId, opts.categoryId, at],
    );
    if (row) {
      return { ruleId: row.id, scope: row.scope, kind: row.kind, percent: Number(row.percent ?? 0), fixedPaise: row.fixedPaise ?? 0 };
    }
    // No rule at all: price it exactly the way this codebase priced everything before Phase G.
    const s = await this.settings.inTx(q);
    return { ruleId: null, scope: 'platform', kind: 'percent', percent: s.commissionPercent, fixedPaise: 0 };
  }

  /**
   * The rate a booking was already charged under, by the rule it stored.
   *
   * Used by the re-pricing path, which must not resolve again: see the file header. A rule that has
   * since been deleted (only possible by deleting its category or vendor, which cascades) falls
   * back the same way a pre-Phase-G booking does.
   */
  async rateOfRule(q: Queryable, ruleId: string | null): Promise<CommissionRate> {
    if (ruleId) {
      const row = await this.db.one<{ id: string; scope: CommissionScope; kind: CommissionKind; percent: number | null; fixedPaise: number | null }>(
        q,
        `SELECT id, scope, kind, percent::float AS percent, fixed_paise AS "fixedPaise" FROM commission_rules WHERE id = $1`,
        [ruleId],
      );
      if (row) return { ruleId: row.id, scope: row.scope, kind: row.kind, percent: Number(row.percent ?? 0), fixedPaise: row.fixedPaise ?? 0 };
    }
    const s = await this.settings.inTx(q);
    return { ruleId: null, scope: 'platform', kind: 'percent', percent: s.commissionPercent, fixedPaise: 0 };
  }

  /**
   * The rate as money, on whichever base the caller prices from.
   *
   * The base is deliberately the caller's: a slot booking's commission has always been a share of
   * the whole amount, and an engine booking's a share of the subtotal before tax. Phase G changes
   * who sets the *rate*, not what it is a share of — moving that would silently reprice every
   * future booking, which is the one thing this module exists to prevent.
   *
   * **The ceiling is the advance, not the booking.** A percentage rate may not exceed the advance
   * percentage — `publish` refuses one that does, "or the payout would be negative". A fixed rate
   * had no equivalent check anywhere and was quietly capped at the *whole booking*, so a flat
   * ₹50,000 rule against a ₹20,000 booking took every paisa of it and the vendor was paid nothing.
   * The guarantee the percent path makes was simply absent from the fixed one.
   *
   * It is the same invariant either way: commission comes out of the advance, so it can never be
   * more than the advance. A fixed rate that is too big for a particular booking is cut down to
   * that booking's advance rather than refused, because the rule is not wrong — it was published
   * for a vendor whose bookings are usually larger, and refusing the booking outright would punish
   * the customer for an administrative decision they cannot see. The cut is recorded by the caller
   * that is writing money, so it is not silent.
   *
   * Negative is impossible: the column refuses it.
   */
  amountOn(rate: CommissionRate, basePaise: number, advancePaise: number): number {
    if (basePaise <= 0) return 0;
    const paise = rate.kind === 'fixed' ? rate.fixedPaise : Math.round((basePaise * rate.percent) / 100);
    return Math.max(0, Math.min(paise, Math.max(0, advancePaise)));
  }

  /** True when this rate would be cut down on this booking — the caller records it rather than hiding it. */
  cappedOn(rate: CommissionRate, basePaise: number, advancePaise: number): boolean {
    if (basePaise <= 0) return false;
    const wanted = rate.kind === 'fixed' ? rate.fixedPaise : Math.round((basePaise * rate.percent) / 100);
    return wanted > Math.max(0, advancePaise);
  }

  // ------------------------------------------------------------------ admin

  /** Every rule, newest first, with the names of what it points at. */
  async list(opts: { scope?: CommissionScope; vendorId?: string; categoryId?: number; activeOnly?: boolean }) {
    const args: unknown[] = [];
    const where: string[] = [];
    if (opts.scope) {
      args.push(opts.scope);
      where.push(`r.scope = $${args.length}`);
    }
    if (opts.vendorId) {
      args.push(opts.vendorId);
      where.push(`r.vendor_id = $${args.length}`);
    }
    if (opts.categoryId) {
      args.push(opts.categoryId);
      where.push(`r.category_id = $${args.length}`);
    }
    if (opts.activeOnly) where.push(`r.effective_from <= now() AND (r.effective_to IS NULL OR r.effective_to > now())`);
    const { rows } = await this.db.query(
      `SELECT ${RULE_COLUMNS}, c.name_en AS "categoryName", v.business_name AS "vendorName", a.email AS "createdByEmail",
              (r.effective_from <= now() AND (r.effective_to IS NULL OR r.effective_to > now())) AS live,
              (SELECT count(*)::int FROM bookings b WHERE b.commission_rule_id = r.id) AS "bookingsCharged"
         FROM commission_rules r
         LEFT JOIN categories c ON c.id = r.category_id
         LEFT JOIN vendors v ON v.id = r.vendor_id
         LEFT JOIN admin_users a ON a.id = r.created_by
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY r.effective_from DESC, r.created_at DESC
        LIMIT 500`,
      args,
    );
    return { items: rows };
  }

  /**
   * What a given vendor is charged right now, and what they would have been charged on any day —
   * the answer the panel shows next to a vendor, and the one a support call actually needs.
   */
  async effectiveFor(vendorId: string, at?: Date) {
    const v = await this.db.one<{ category_id: number; business_name: string }>(
      this.db,
      'SELECT category_id, business_name FROM vendors WHERE id = $1',
      [vendorId],
    );
    if (!v) throw new AppError('VENDOR_NOT_FOUND', 'Vendor not found.', HttpStatus.NOT_FOUND);
    const rate = await this.rateFor(this.db, { vendorId, categoryId: v.category_id, at });
    return { vendorId, vendorName: v.business_name, at: (at ?? new Date()).toISOString(), ...rate };
  }

  /**
   * Publishing a rule.
   *
   * Three things are refused here rather than discovered later:
   *  - a rate in the past, because a rule that starts before now would change what a booking taken
   *    this morning *would have* been charged, and the panel would then show a history that never
   *    happened. Backdating is a correction, not a rate change, and has no button;
   *  - a percent above the platform's advance, which is the same invariant `platform_settings`
   *    already enforces: commission is taken out of the advance, and one larger than it would mean
   *    a payout computed as a negative number;
   *  - an overlap with an existing rule for the same target — refused by the database, and turned
   *    into a sentence here.
   */
  /**
   * The same rate across many vendors or many categories, in one act.
   *
   * Phase G recorded "no scheduled or bulk commission changes". Scheduling was already there — a
   * rule with a future `effectiveFrom` simply does not apply until it starts, and
   * `admin-commission.spec` has always proved it. Bulk was the half that was missing: moving a
   * hundred vendors onto 8% meant a hundred requests, each its own chance to stop halfway with no
   * record of where.
   *
   * **Each target is published on its own, and every outcome is reported.** The alternative — one
   * transaction, all or nothing — sounds safer and is worse here: a single vendor with an
   * overlapping rule would refuse a rollout for the other ninety-nine, and the admin would be
   * told only that *something* clashed. Commission rates are per-target by nature, so some
   * vendors moving and some not is an ordinary state the rules list already shows. What must never
   * happen is a silent skip, so the response names every target that did not take and why.
   *
   * Nothing new happens to the money: each target goes through `create` above, with the same
   * validation, the same overlap constraint and the same audit row. There is no second path by
   * which a rate can be published.
   */
  async createMany(adminId: string, input: Omit<CommissionRuleInput, 'vendorId' | 'categoryId'> & {
    vendorIds?: string[];
    categoryIds?: number[];
  }) {
    const targets: Array<{ vendorId?: string; categoryId?: number }> =
      input.scope === 'vendor'
        ? (input.vendorIds ?? []).map((vendorId) => ({ vendorId }))
        : (input.categoryIds ?? []).map((categoryId) => ({ categoryId }));

    if (input.scope === 'platform') {
      throw new AppError('VALIDATION', 'There is one platform, so a platform rate is not a bulk change.', HttpStatus.BAD_REQUEST, { field: 'scope' });
    }
    if (!targets.length) {
      throw new AppError('VALIDATION', 'Name the vendors or categories this applies to.', HttpStatus.BAD_REQUEST, {
        field: input.scope === 'vendor' ? 'vendorIds' : 'categoryIds',
      });
    }
    if (new Set(targets.map((t) => t.vendorId ?? t.categoryId)).size !== targets.length) {
      throw new AppError('VALIDATION', 'Each vendor or category once, please.', HttpStatus.BAD_REQUEST);
    }

    const published: unknown[] = [];
    const skipped: Array<{ vendorId?: string; categoryId?: number; code: string; message: string }> = [];
    for (const target of targets) {
      try {
        published.push(await this.create(adminId, { ...input, ...target }));
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        skipped.push({ ...target, code: err.code, message: err.message });
      }
    }
    return { published, skipped, publishedCount: published.length, skippedCount: skipped.length };
  }

  async create(adminId: string, input: CommissionRuleInput) {
    const from = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
    if (Number.isNaN(from.getTime())) throw new AppError('VALIDATION', 'That is not a real date.', HttpStatus.BAD_REQUEST, { field: 'effectiveFrom' });
    // A minute of slack, so "now" typed by a human and sent a few seconds later is not the past.
    if (from.getTime() < Date.now() - 60_000) {
      throw new AppError('COMMISSION_BACKDATED', 'A rate can only start now or in the future.', HttpStatus.BAD_REQUEST, { field: 'effectiveFrom' });
    }
    const to = input.effectiveTo ? new Date(input.effectiveTo) : null;
    if (to && (Number.isNaN(to.getTime()) || to <= from)) {
      throw new AppError('VALIDATION', 'The end must be after the start.', HttpStatus.BAD_REQUEST, { field: 'effectiveTo' });
    }
    /**
     * The kind and the number it is expressed in are one fact. The column refuses the mismatch too,
     * but a constraint violation reaches the caller as a 500 — so it is said here, in a sentence,
     * and the constraint stays as the thing that makes it true rather than the thing that explains it.
     */
    if (input.kind === 'percent' && input.percent === undefined) {
      throw new AppError('VALIDATION', 'A percentage rate needs a percent.', HttpStatus.BAD_REQUEST, { field: 'percent' });
    }
    if (input.kind === 'fixed' && input.fixedPaise === undefined) {
      throw new AppError('VALIDATION', 'A flat rate needs an amount.', HttpStatus.BAD_REQUEST, { field: 'fixedPaise' });
    }
    if (input.kind === 'percent') {
      const s = await this.settings.get();
      if ((input.percent ?? 0) > s.advancePercent) {
        throw new AppError('COMMISSION_ABOVE_ADVANCE', `Commission cannot be more than the ${s.advancePercent}% advance, or the payout would be negative.`,
          HttpStatus.BAD_REQUEST, { field: 'percent', advancePercent: s.advancePercent });
      }
    }

    return this.db.tx(async (client) => {
      if (input.scope === 'category' && !(await this.db.one(client, 'SELECT 1 FROM categories WHERE id = $1', [input.categoryId]))) {
        throw new AppError('CATEGORY_NOT_FOUND', 'Category not found.', HttpStatus.BAD_REQUEST, { field: 'categoryId' });
      }
      if (input.scope === 'vendor' && !(await this.db.one(client, 'SELECT 1 FROM vendors WHERE id = $1', [input.vendorId]))) {
        throw new AppError('VENDOR_NOT_FOUND', 'Vendor not found.', HttpStatus.BAD_REQUEST, { field: 'vendorId' });
      }
      let row;
      try {
        row = await this.db.one(
          client,
          `INSERT INTO commission_rules (scope, category_id, vendor_id, kind, percent, fixed_paise, effective_from, effective_to, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [input.scope, input.scope === 'category' ? input.categoryId : null, input.scope === 'vendor' ? input.vendorId : null,
            input.kind, input.kind === 'percent' ? input.percent : null, input.kind === 'fixed' ? input.fixedPaise : null,
            from, to, input.note?.trim() || null, adminId],
        );
      } catch (err) {
        // 23P01 — the EXCLUDE constraint. Two rates for one target over one period is an ambiguity,
        // not a preference, so it is refused rather than resolved by whichever row sorts first.
        if ((err as { code?: string }).code === '23P01') {
          throw new AppError('COMMISSION_OVERLAPS', 'Another rate for this already covers part of that period. Close it first.', HttpStatus.CONFLICT);
        }
        throw err;
      }
      await this.audit(client, adminId, 'commission.create', row!.id, null, { ...input, effectiveFrom: from, effectiveTo: to });
      return this.one(client, row!.id);
    });
  }

  /**
   * Ending a rule.
   *
   * A rule is never edited: the numbers on it are what somebody was charged, and changing them
   * would rewrite the reason for money that has already moved. Closing it is the only change, and
   * the close can only be now or later — the same reasoning as above, from the other end.
   */
  async close(adminId: string, id: string, effectiveTo?: string) {
    const at = effectiveTo ? new Date(effectiveTo) : new Date();
    if (Number.isNaN(at.getTime())) throw new AppError('VALIDATION', 'That is not a real date.', HttpStatus.BAD_REQUEST, { field: 'effectiveTo' });
    if (at.getTime() < Date.now() - 60_000) {
      throw new AppError('COMMISSION_BACKDATED', 'A rate can only be ended now or in the future.', HttpStatus.BAD_REQUEST, { field: 'effectiveTo' });
    }
    return this.db.tx(async (client) => {
      const before = await this.db.one<{ effective_from: Date; effective_to: Date | null }>(
        client,
        'SELECT effective_from, effective_to FROM commission_rules WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!before) throw new AppError('NOT_FOUND', 'Rate not found.', HttpStatus.NOT_FOUND);
      if (before.effective_to) throw new AppError('COMMISSION_CLOSED', 'This rate has already been ended.', HttpStatus.CONFLICT);
      if (at <= before.effective_from) {
        throw new AppError('VALIDATION', 'The end must be after the rate started.', HttpStatus.BAD_REQUEST, { field: 'effectiveTo' });
      }
      await client.query('UPDATE commission_rules SET effective_to = $2 WHERE id = $1', [id, at]);
      await this.audit(client, adminId, 'commission.close', id, { effectiveTo: before.effective_to }, { effectiveTo: at });
      return this.one(client, id);
    });
  }

  private one(q: Queryable, id: string) {
    return this.db.one(
      q,
      `SELECT ${RULE_COLUMNS}, c.name_en AS "categoryName", v.business_name AS "vendorName"
         FROM commission_rules r
         LEFT JOIN categories c ON c.id = r.category_id
         LEFT JOIN vendors v ON v.id = r.vendor_id
        WHERE r.id = $1`,
      [id],
    );
  }

  private audit(q: Queryable, adminId: string, action: string, targetId: string, before: unknown, after: unknown) {
    return writeAudit(q, adminId, action, 'commission_rule', targetId, before as object, after as object);
  }
}
