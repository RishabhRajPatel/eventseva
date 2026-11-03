// The website's cart. What it keeps and when a package still applies is the same code the app runs
// (@eventseva/app-shared); only where it is stored differs — localStorage here, a file on the phone.
import { useSyncExternalStore } from 'react';
import { createCart, type CartState, type CartStorage } from '@eventseva/app-shared';

export { MAX_CART_ITEMS, missingBundleServices } from '@eventseva/app-shared';
export type { AddResult, CartItem, CartState } from '@eventseva/app-shared';

const KEY = 'eventseva.cart';

/** localStorage, or nothing at all when the browser refuses it (private mode, blocked cookies). */
function browserStorage(): CartStorage {
  return {
    load: () => (typeof window === 'undefined' ? null : window.localStorage.getItem(KEY)),
    save: (json) => {
      if (typeof window !== 'undefined') window.localStorage.setItem(KEY, json);
    },
  };
}

export const cart = createCart();

let attached = false;
/** Called once on the client, after hydration — the server has no cart to read. */
export function attachCartStorage() {
  if (attached || typeof window === 'undefined') return;
  attached = true;
  try {
    cart.attachStorage(browserStorage());
  } catch {
    // Storage blocked: the cart still works, it just does not survive a reload.
  }
}

/**
 * The server renders an empty cart, so the first client render must match it. `getServerSnapshot`
 * returns the same empty state; the real one arrives on the next render, after attachCartStorage.
 */
const EMPTY: CartState = { items: [], bundle: null };
const serverSnapshot = () => EMPTY;

export function useCart() {
  return useSyncExternalStore(cart.subscribe, cart.get, serverSnapshot);
}
