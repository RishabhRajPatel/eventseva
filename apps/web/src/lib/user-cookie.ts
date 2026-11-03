// The two cookies the browser may read: who is logged in on the customer side, and who is logged
// in on the vendor side. The tokens are httpOnly and are not here.
import type { Language } from '@eventseva/core';

export const USER_COOKIE = 'es_user';
export const VENDOR_COOKIE = 'es_vendor';

export type VendorStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'on_hold';

export interface PublicUser {
  id: string;
  name: string | null;
  phone: string;
  language: Language;
  /** Vendor sessions only: the business this person runs, once they have started one. */
  vendor?: { id: string; status: VendorStatus } | null;
}

const STATUSES: VendorStatus[] = ['draft', 'pending', 'approved', 'rejected', 'on_hold'];

/** Parses the cookie value. Anything unexpected reads as logged out rather than throwing. */
export function parseUser(raw: string | null | undefined): PublicUser | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as Partial<PublicUser>;
    if (typeof v.id !== 'string' || !v.id || typeof v.phone !== 'string') return null;
    const vendor =
      v.vendor && typeof v.vendor.id === 'string' && STATUSES.includes(v.vendor.status) ? { id: v.vendor.id, status: v.vendor.status } : null;
    return {
      id: v.id,
      phone: v.phone,
      name: typeof v.name === 'string' ? v.name : null,
      language: v.language === 'hi' ? 'hi' : 'en',
      // Absent for a customer cookie; null when a vendor has not started a business yet.
      ...(v.vendor !== undefined ? { vendor } : {}),
    };
  } catch {
    return null;
  }
}

/** Reads one out of a `document.cookie` string. */
export function userFromCookieString(cookie: string, name: string = USER_COOKIE): PublicUser | null {
  for (const part of cookie.split('; ')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq) === name) return parseUser(part.slice(eq + 1));
  }
  return null;
}

// Parsed once per distinct cookie value. `useSyncExternalStore` compares snapshots by identity, so
// returning a fresh object on every read would re-render for ever.
const cache = new Map<string, { raw: string; value: PublicUser | null }>();

function read(name: string): PublicUser | null {
  if (typeof document === 'undefined') return null;
  const raw = document.cookie;
  const hit = cache.get(name);
  if (hit?.raw === raw) return hit.value;
  const value = userFromCookieString(raw, name);
  cache.set(name, { raw, value });
  return value;
}

export const readUser = (): PublicUser | null => read(USER_COOKIE);
export const readVendor = (): PublicUser | null => read(VENDOR_COOKIE);

/** Drops one when the server says the session is gone, so the header stops showing a name. */
export function forgetUser(name: string = USER_COOKIE) {
  if (typeof document !== 'undefined') document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
  cache.delete(name);
}
