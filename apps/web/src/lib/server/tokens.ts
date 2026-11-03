// The website's logins, held on the Next server.
//
// The apps keep their tokens in SecureStore, which a browser has no equivalent of: anything
// JavaScript can read, an injected script can read too. So a token pair never reaches the browser
// at all. It lives in httpOnly cookies, and the proxies (`/api/*` for a customer, `/papi/*` for a
// vendor) attach the access token on the way through. What the browser does get is a readable
// cookie with the name and language the header draws — nothing that grants access.
//
// There are two sessions, not one. The API scopes a token to the app it was issued for
// (`PartnerAppGuard`), and one person can be both a customer and a vendor — the same person who
// books a photographer may also rent out chairs. Separate cookie names mean logging in to the
// dashboard never logs them out of their own bookings, exactly as having both apps installed.
import type { LoginResult, Me, TokenPair, VendorStatus } from '@eventseva/app-shared';
import { cookies } from 'next/headers';

/** Which login a call belongs to. The API's `app` claim, under another name. */
export type Audience = 'customer' | 'partner';

const COOKIES = {
  customer: { access: 'es_at', refresh: 'es_rt', who: 'es_user' },
  partner: { access: 'es_at_p', refresh: 'es_rt_p', who: 'es_vendor' },
} as const satisfies Record<Audience, { access: string; refresh: string; who: string }>;

export const cookieNames = (audience: Audience) => COOKIES[audience];

export const ACCESS_COOKIE = COOKIES.customer.access;
export const REFRESH_COOKIE = COOKIES.customer.refresh;
/** Readable by the browser: who is logged in, for the header. Never a credential. */
export const USER_COOKIE = COOKIES.customer.who;
export const VENDOR_COOKIE = COOKIES.partner.who;

export const API_URL = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');

/** Refresh tokens last 30 days and rotate on every use (see token.service.ts). */
const REFRESH_MAX_AGE_SEC = 30 * 24 * 3600;

const secure = process.env.NODE_ENV === 'production';

/**
 * The part of the cookie API the writers need. Both `cookies()` in a Server Action and
 * `response.cookies` on a NextResponse satisfy it, so the proxies and the login handlers share these.
 */
export interface CookieWriter {
  set(name: string, value: string, options: Record<string, unknown>): unknown;
}

type CookieJar = Awaited<ReturnType<typeof cookies>>;

export interface PublicUser {
  id: string;
  name: string | null;
  phone: string;
  language: Me['language'];
  /** Partner sessions only: the business this person runs, once they have started one. */
  vendor?: { id: string; status: VendorStatus } | null;
}

/**
 * `lax` is what a booking site needs: someone coming back from Razorpay or from a link in an SMS
 * arrives on a top-level GET, which `lax` allows and `strict` would send to the login screen.
 * Writes still never carry the cookie from another site.
 */
const base = { httpOnly: true, secure, sameSite: 'lax', path: '/' } as const;

export function setSessionCookies(jar: CookieWriter, audience: Audience, tokens: TokenPair, user?: PublicUser) {
  const name = COOKIES[audience];
  // The access cookie outlives the token by a minute so an expired-but-present cookie still
  // reaches the proxy, which then refreshes it. A missing cookie would read as logged out.
  jar.set(name.access, tokens.accessToken, { ...base, maxAge: tokens.accessExpiresInSec + 60 });
  jar.set(name.refresh, tokens.refreshToken, { ...base, maxAge: REFRESH_MAX_AGE_SEC });
  if (user) jar.set(name.who, JSON.stringify(user), { ...base, httpOnly: false, maxAge: REFRESH_MAX_AGE_SEC });
}

export function clearSessionCookies(jar: CookieWriter, audience: Audience) {
  const name = COOKIES[audience];
  for (const cookie of [name.access, name.refresh]) jar.set(cookie, '', { ...base, maxAge: 0 });
  jar.set(name.who, '', { ...base, httpOnly: false, maxAge: 0 });
}

export function readUserCookie(jar: CookieJar, audience: Audience = 'customer'): PublicUser | null {
  const raw = jar.get(COOKIES[audience].who)?.value;
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<PublicUser>;
    if (typeof v.id !== 'string' || !v.id || typeof v.phone !== 'string') return null;
    return {
      id: v.id,
      phone: v.phone,
      name: v.name ?? null,
      language: v.language === 'hi' ? 'hi' : 'en',
      ...(audience === 'partner' ? { vendor: v.vendor ?? null } : {}),
    };
  } catch {
    return null;
  }
}

export const publicUser = (login: LoginResult, audience: Audience): PublicUser => ({
  id: login.user.id,
  name: login.user.name,
  phone: login.user.phone,
  language: login.user.language,
  // Only the dashboard needs to know whether a business exists yet, and which one.
  ...(audience === 'partner' ? { vendor: login.vendor } : {}),
});

/**
 * One refresh at a time per token. Refresh tokens rotate, and the API treats a second use of the
 * same one as a stolen token and closes every session (`REFRESH_REUSED`). Two tabs whose access
 * token expires in the same second would do exactly that, so callers share one call here.
 */
const inFlight = new Map<string, Promise<TokenPair | null>>();

export function refreshTokens(refreshToken: string): Promise<TokenPair | null> {
  const running = inFlight.get(refreshToken);
  if (running) return running;
  const call = (async (): Promise<TokenPair | null> => {
    try {
      const res = await fetch(`${API_URL}/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken }),
        cache: 'no-store',
      });
      if (!res.ok) return null;
      return (await res.json()) as TokenPair;
    } catch {
      return null;
    } finally {
      // Kept briefly after it settles so the tabs that queued behind it reuse the answer
      // instead of starting a second rotation with a token that is now spent.
      setTimeout(() => inFlight.delete(refreshToken), 10_000).unref?.();
    }
  })();
  inFlight.set(refreshToken, call);
  return call;
}
