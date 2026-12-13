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
 * Keyed on the bearer token, hashed — the raw token is a credential and must not become a key in a
 * rate-limit store, where it would outlive the request and be read back by anything that can see
 * that store. A caller with no token has nothing to key on and falls back to their address, which is
 * what the logged-out endpoints want anyway.
 *
 * A driver who refreshes their token gets a fresh budget. That is accepted: this limit exists to
 * slow a phone grinding through freshly-issued codes, and the hard stop on guessing is
 * `handover_codes.attempts`, which locks a single code after five wrong tries no matter who asks.
 */
export function callerTracker(req: Record<string, unknown>): string {
  const headers = (req?.headers ?? {}) as Record<string, unknown>;
  const [scheme, token] = String(headers.authorization ?? '').split(' ');
  if (scheme === 'Bearer' && token) return `u:${createHash('sha256').update(token).digest('base64url')}`;
  const ips = req?.ips as string[] | undefined;
  return `ip:${ips?.length ? ips[0] : (req?.ip as string | undefined)}`;
}
