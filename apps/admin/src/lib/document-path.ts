// Kept free of workspace imports so the node test runner can load it (see errors.ts for why).

/**
 * A signed path on our own API, as local media storage returns while developing
 * (`/v1/uploads/private?…`). Same-origin by construction — a path cannot name another host — so it
 * needs no allow-list; it only has to be reached through the panel's `/api` proxy.
 *
 * Deliberately strict: `//host` is protocol-relative and would leave the origin, so it is refused.
 */
export function sameOriginApiPath(viewUrl: unknown): string | null {
  return typeof viewUrl === 'string' && /^\/v1\/[\w/-]/.test(viewUrl) ? `/api${viewUrl}` : null;
}
