// What is already being asked for, against one booking line.
//
// Two paths bill a damaged or missing item: the counted return (`FulfilmentService.recordReturn`)
// and a damage report asking for a charge (`DamageService.raiseCharge`). Before Phase E's
// reconciliation each applied its own ceiling — the rates agreed in the booking times the counted
// quantity — and neither looked at the other, so the same three broken chairs could carry two
// charges, each one correct on its own terms.
//
// The rule both paths now share: **the agreed rate times the counted quantity is the ceiling for
// the line, across both paths together.** This file is where "how much of that ceiling is already
// spoken for" is written down once, so the two callers cannot drift apart on the answer.
import type { Queryable } from '../db/db.service';

/**
 * A charge that is not `waived` is still asking for money — including one an admin already
 * `resolved` and one the customer `disputed`, because a dispute is an argument about a charge, not
 * its withdrawal. Only waiving takes a charge out of the reckoning, which is exactly what
 * `DamageService.resolve` does when nobody was found answerable.
 */
export const LIVE_CHARGE_STATUSES = ['proposed', 'accepted', 'disputed', 'resolved'] as const;

/**
 * Paise already charged against one line by *any* path.
 *
 * Charges written before `booking_line_id` existed carry NULL and are counted against no line —
 * they are not guessed at from their description, so a booking that predates the column behaves
 * exactly as it did.
 */
export async function chargedOnLine(client: Queryable, lineId: string, except?: string | null): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT COALESCE(sum(amount_paise), 0)::bigint AS n
       FROM booking_charges
      WHERE booking_line_id = $1
        AND status = ANY($2::text[])
        AND ($3::uuid IS NULL OR id <> $3)`,
    [lineId, LIVE_CHARGE_STATUSES as unknown as string[], except ?? null],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * A charge the counted return raised on this line that the customer has already answered.
 *
 * "Answered" is anything past `proposed` — accepted, disputed, or decided. Those are not rewritten
 * behind the customer's back when a damage report asks for the same units; the vendor is told to
 * settle the charge that exists instead of raising a second one.
 */
export async function answeredCountCharge(client: Queryable, lineId: string):
Promise<{ id: string; amountPaise: number; status: string } | null> {
  const { rows } = await client.query<{ id: string; amount_paise: number; status: string }>(
    `SELECT c.id, c.amount_paise, c.status
       FROM booking_charges c
      WHERE c.booking_line_id = $1
        AND c.kind IN ('damage', 'missing')
        AND c.status = ANY($2::text[])
        AND c.status <> 'proposed'
        AND NOT EXISTS (SELECT 1 FROM damage_reports r WHERE r.charge_id = c.id)
      ORDER BY c.created_at
      LIMIT 1`,
    [lineId, LIVE_CHARGE_STATUSES as unknown as string[]],
  );
  const r = rows[0];
  return r ? { id: r.id, amountPaise: r.amount_paise, status: r.status } : null;
}

/**
 * A damage report's charge takes over from the counted return's, for the same units.
 *
 * The count's charge is reduced by what the report now asks for, and waived outright when nothing
 * of it is left — `booking_charges.amount_paise` is `CHECK (> 0)`, so there is no such thing as a
 * zero charge to leave lying about. Only unanswered (`proposed`) charges are touched, and only
 * ones no report raised; `answeredCountCharge` is what stops this being reached otherwise.
 */
export async function supersedeCountCharge(
  client: Queryable, lineId: string, amountPaise: number, by: string, reportId: string,
): Promise<{ reducedPaise: number; charges: string[] }> {
  const { rows } = await client.query<{ id: string; amount_paise: number }>(
    `SELECT c.id, c.amount_paise
       FROM booking_charges c
      WHERE c.booking_line_id = $1 AND c.kind IN ('damage', 'missing') AND c.status = 'proposed'
        AND NOT EXISTS (SELECT 1 FROM damage_reports r WHERE r.charge_id = c.id)
      ORDER BY c.created_at
      FOR UPDATE`,
    [lineId],
  );
  let left = amountPaise;
  let reduced = 0;
  const touched: string[] = [];
  const note = `Superseded by damage report ${reportId.slice(0, 8)}`;
  for (const c of rows) {
    if (left <= 0) break;
    const take = Math.min(left, c.amount_paise);
    if (take >= c.amount_paise) {
      await client.query(
        `UPDATE booking_charges SET status = 'waived', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`,
        [c.id, by, note],
      );
    } else {
      await client.query(
        `UPDATE booking_charges SET amount_paise = amount_paise - $2, description = description || $3 WHERE id = $1`,
        [c.id, take, ` — ${note}`],
      );
    }
    left -= take;
    reduced += take;
    touched.push(c.id);
  }
  return { reducedPaise: reduced, charges: touched };
}

/** The same, for every line of a booking at once: `lineId → paise already charged`. */
export async function chargedOnLines(client: Queryable, bookingId: string): Promise<Map<string, number>> {
  const { rows } = await client.query<{ booking_line_id: string; n: string }>(
    `SELECT c.booking_line_id, sum(c.amount_paise)::bigint AS n
       FROM booking_charges c
      WHERE c.booking_id = $1 AND c.booking_line_id IS NOT NULL AND c.status = ANY($2::text[])
      GROUP BY c.booking_line_id`,
    [bookingId, LIVE_CHARGE_STATUSES as unknown as string[]],
  );
  return new Map(rows.map((r) => [r.booking_line_id, Number(r.n)]));
}
