// Phase H, Module 6 — one way to write an audit row.
//
// Before this file there were twenty-six hand-written `INSERT INTO admin_audit_log` statements
// spread across eighteen files. They all recorded the same five things and they were all correct,
// but there was nowhere to add a sixth — which is exactly what the brief asks for, in the form of a
// request correlation id.
//
// ## The correlation id
//
// `booking_state_history` has recorded which HTTP request caused each state change for some time,
// by reading a transaction-local setting that the connection helper puts in place at `BEGIN`. The
// audit log can read the same setting, and now does, so one request that approves a vendor, writes
// an audit row and moves a booking carries one id across all three. `X-Request-Id` on the way in is
// honoured if it looks like an id; otherwise one is minted, and either way it comes back on the
// response — so a support ticket quoting a request id leads straight to every row it touched.
//
// There is a column DEFAULT doing the same job, which covers writes inside a transaction. This
// helper passes the id explicitly as well, because plenty of audit rows are written outside one and
// a transaction-local setting is, correctly, invisible to those.
//
// ## What never goes in
//
// `before` and `after` are JSON snapshots of a row, and rows contain things that must not be
// copied into a log that a different set of people read. `redact()` below drops them by name on
// the way past: password hashes, TOTP secrets, recovery codes, OTP codes, session and bearer
// tokens, gateway keys, and bank account numbers. It is a denylist and denylists leak, so it is a
// second line of defence and not the first — the first is passing the helper only the fields the
// log is actually for.
import { currentRequestId } from '../db/actor';
import type { Queryable } from '../db/db.service';

/**
 * Keys whose values never belong in an audit row, matched case-insensitively against the whole key
 * name. Deliberately broad: `tokens_valid_after` is a timestamp and harmless, but losing it from a
 * log is cheaper than reasoning about which `token` is which at three in the morning.
 *
 * The cost of that is real and was paid three times in this phase alone: `passwordOk`,
 * `usedRecoveryCode` and `recoveryCodesLeft` all described *outcomes* and all contained nothing
 * secret, and all three were redacted because their names contain "password" or "recovery". Each
 * time the rule stayed and the field was renamed — `reason`, `secondFactor`, `codesLeft`.
 *
 * A greedy denylist that occasionally over-redacts is the correct trade. The fix for a false
 * positive is to name the field after what it *means* rather than after the secret it is about,
 * because the alternative — poking a hole in the rule for a field that looked harmless — is how a
 * denylist stops working. A redacted row is not a security win either: it is a row that no longer
 * says anything, which is the failure the log exists to prevent.
 */
const SECRET_KEYS =
  /pass(word)?|secret|totp|recovery|otp|code_hash|token|bearer|session|razorpay_key|api_key|account_number|ifsc|cvv|card/i;

export const REDACTED = '[redacted]';

/** Drops secret-looking values from a snapshot, recursively, leaving the shape intact. */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redact) as unknown as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? REDACTED : redact(v);
    }
    return out as unknown as T;
  }
  return value;
}

/**
 * Records one administrative action.
 *
 * Pass the same `q` the surrounding work is using: inside `db.tx` the audit row commits or rolls
 * back with the thing it describes, which is the only way a log and the state it logs stay in
 * agreement.
 */
export async function writeAudit(
  q: Queryable,
  adminId: string,
  action: string,
  targetType: string,
  targetId: string,
  before: object | null,
  after: object | null,
  requestId: string | null = currentRequestId() ?? null,
) {
  await q.query(
    `INSERT INTO admin_audit_log (admin_id, action, target_type, target_id, before, after, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [adminId, action, targetType, targetId, before ? redact(before) : null, after ? redact(after) : null, requestId],
  );
}
