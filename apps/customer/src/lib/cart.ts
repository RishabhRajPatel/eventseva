// The app's cart. The cart itself (what it keeps, which package still applies, what a saved cart
// restores to) is shared with the website in @eventseva/app-shared; this file holds the app's one
// instance and the React hook screens use.
import { useSyncExternalStore } from 'react';
import { createCart } from '@eventseva/app-shared';

export { MAX_CART_ITEMS, missingBundleServices, restoreCart } from '@eventseva/app-shared';
export type { AddResult, CartItem, CartState, CartStorage } from '@eventseva/app-shared';

export const cart = createCart();

export function useCart() {
  return useSyncExternalStore(cart.subscribe, cart.get, cart.get);
}
