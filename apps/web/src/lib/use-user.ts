'use client';

// Who is logged in, for pages that have to ask before they fetch anything.
//
// The server has no cookie to read when it renders (the page is the same for everyone until the
// browser has it), so the server snapshot is always `null` and the real answer arrives on the first
// client render. `useSyncExternalStore` is what makes that legal: React knows the two differ and
// re-renders rather than warning about mismatched HTML.
import { useSyncExternalStore } from 'react';
import { readUser, readVendor, type PublicUser } from './user-cookie';

/**
 * Nothing pushes cookie changes, so there is nothing to subscribe to. A login or a logout reloads
 * the page, which is when the value is read again.
 */
const subscribe = () => () => {};
const serverSnapshot = (): PublicUser | null => null;

/** The customer: `null` on the server and before hydration; the customer, or null, after. */
export const useUser = (): PublicUser | null => useSyncExternalStore(subscribe, readUser, serverSnapshot);

/** The vendor, from the separate dashboard session. */
export const useVendorUser = (): PublicUser | null => useSyncExternalStore(subscribe, readVendor, serverSnapshot);

/**
 * False while the server's HTML is still what is on screen, true once the browser has taken over.
 * It is what tells "nobody is logged in" apart from "the cookie has not been read yet".
 */
export const useHydrated = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

/** `null` while it is not yet known, then true/false — for "log in first" screens. */
export function useLoggedIn(): boolean | null {
  const user = useUser();
  return useHydrated() ? !!user : null;
}

/** The same, for the vendor dashboard. */
export function useVendorLoggedIn(): boolean | null {
  const vendor = useVendorUser();
  return useHydrated() ? !!vendor : null;
}
