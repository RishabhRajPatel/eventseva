// What the /api proxy forwards, and what it refuses. Kept apart from the route handler so the
// rules can be read — and tested — without pulling in the Next server.

/**
 * Routes that hand out, rotate or spend a token. Letting one through would put a token in a fetch
 * response, which is exactly what keeping them in httpOnly cookies is for. Logging in and out goes
 * through /auth/login and /auth/logout, which keep the pair on the server.
 */
export const BLOCKED = new Set(['v1/auth/otp/verify', 'v1/auth/refresh', 'v1/auth/logout', 'v1/auth/logout-all']);

/**
 * Request headers worth forwarding. Everything else — cookies above all, but also host and origin —
 * stays here: the API authenticates with the bearer token the proxy adds, and nothing else.
 */
export const FORWARD = ['content-type', 'accept', 'accept-language', 'idempotency-key', 'x-request-id'];

/** True when the browser may not ask for this path through the proxy. */
export const isBlocked = (path: string) => BLOCKED.has(path);
