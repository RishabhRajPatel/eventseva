import { createHash } from 'node:crypto';

/**
 * Who a rate-limit budget belongs to, for the `gate` throttler.
 *
 * The default throttler keys on the address a request came from, which is right for anything a
 * logged-out caller can reach — the OTP endpoints especially, where the whole point is to stop one
 * machine asking for codes. It is wrong for the driver typing a customer's code at a gate: a fleet
 * behind one carrier NAT, or two drivers on the same lorry's hotspot, are one address, and the first
 * driver to arrive would spend the budget for all of them.
 *
 * Keyed on **who the token says they are**, not on the token itself.
 *
 * This used to hash the whole bearer token, which had an obvious hole: refreshing gave a driver a
 * brand-new budget, so a phone grinding through codes only had to refresh between runs — the
 * cheapest possible thing for it to do. The subject claim is the same across every token a session
 * ever issues, so the budget follows the driver rather than the credential.
 *
 * **The claim is read without verifying the signature, and that is safe here.** This runs as a
 * global guard, before the controller's `AuthGuard`, so no verified identity exists yet. A forged
 * token would key into some other bucket — and then be refused by `AuthGuard` a moment later,
 * having consumed nothing. What this limit protects against is a *real* driver's phone trying codes
 * quickly, and against that an unverified subject is exactly as good as a verified one. Anything
 * unparseable falls back to hashing the token, and a caller with no token to their address, which
 * is what the logged-out endpoints want anyway.
 *
 * The raw token is never a key: it is a credential, and a rate-limit store outlives the request
 * and is readable by anything that can see it.
 *
 * The hard stop on guessing is still `handover_codes.attempts`, which locks a single code after
 * five wrong tries no matter who asks. This only decides how fast somebody may ask.
 */
export function callerTracker(req: Record<string, unknown>): string {
  const headers = (req?.headers ?? {}) as Record<string, unknown>;
  const [scheme, token] = String(headers.authorization ?? '').split(' ');
  if (scheme === 'Bearer' && token) {
    const sub = subjectOf(token);
    return sub ? `u:${sub}` : `t:${createHash('sha256').update(token).digest('base64url')}`;
  }
  const ips = req?.ips as string[] | undefined;
  return `ip:${ips?.length ? ips[0] : (req?.ip as string | undefined)}`;
}

/** The `sub` claim of a JWT, without verifying it — see above for why that is the right call here. */
function subjectOf(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof claims.sub === 'string' && claims.sub ? claims.sub : null;
  } catch {
    // Not a JWT, or not one this server issued. Fall back rather than throw: a malformed header
    // must not take out a route, and the caller is about to be refused by AuthGuard anyway.
    return null;
  }
}
