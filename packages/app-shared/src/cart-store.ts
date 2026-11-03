// The cart: services from one or more vendors for the same event, booked together in one checkout
// (all or none). Kept on the device — a file on the phone, localStorage in a browser — so it
// survives closing the app or the tab; the server prices and checks everything again.
//
// Shared, so a cart behaves the same in both places. It used to live in
// apps/customer/src/lib/cart.ts, which now re-exports it and adds the React hook.
import type { EngineBookingRequest } from './types';

export const MAX_CART_ITEMS = 10;

export interface CartItem {
  /** Local id, so the same service can be in the cart twice (e.g. two cars). */
  key: string;
  vendorId: string;
  vendorName: string;
  serviceTitle: string;
  request: EngineBookingRequest;
}

export interface CartState {
  items: CartItem[];
  /**
   * The package being booked: a vendor's own bundle, or an EventSeva package that spans vendors
   * (then `vendorId` is null). Its discount applies when its services are booked together.
   */
  bundle: { id: string; vendorId: string | null; name: string; discountPercent: number; serviceIds: string[] } | null;
}

/** Where the cart is kept between visits; set once at startup (tests leave it unset). */
export interface CartStorage {
  load(): string | null;
  save(json: string): void;
}

export type AddResult = 'added' | 'full' | 'otherEvent';

/**
 * Whether the package still applies to what is left in the cart. A vendor's bundle goes when none
 * of that vendor's services is left; an EventSeva package spans vendors, so it stays until the cart
 * is empty and the checkout decides (BUNDLE_INCOMPLETE) whether everything required is there.
 */
function keptBundle(bundle: CartState['bundle'], items: CartItem[]): CartState['bundle'] {
  if (!bundle) return null;
  if (bundle.vendorId !== null) return items.some((i) => i.vendorId === bundle.vendorId) ? bundle : null;
  // An EventSeva package has no vendor of its own, so it is matched on its own services: emptying
  // the cart of them — or replacing them with something unrelated — drops the package with them.
  return items.some((i) => bundle.serviceIds.includes(i.request.serviceId)) ? bundle : null;
}

/** Saved cart, without services whose start has passed (they could not be booked any more). */
export function restoreCart(json: string | null, now = Date.now()): CartState {
  if (!json) return { items: [], bundle: null };
  try {
    const saved = JSON.parse(json) as CartState;
    if (!Array.isArray(saved.items)) return { items: [], bundle: null };
    // A cart saved before packages existed has no serviceIds; treat it as having none.
    if (saved.bundle && !Array.isArray(saved.bundle.serviceIds)) saved.bundle.serviceIds = [];
    const items = saved.items.filter((i) => i?.request?.eventId && Date.parse(i.request.startsAt) > now).slice(0, MAX_CART_ITEMS);
    const bundle = keptBundle(saved.bundle, items);
    return { items, bundle };
  } catch {
    return { items: [], bundle: null };
  }
}

/**
 * One cart. Both front ends make exactly one of these at module load and subscribe to it;
 * `createCart` exists so a test can have its own without the saved state of another.
 */
export function createCart() {
  let state: CartState = { items: [], bundle: null };
  const listeners = new Set<() => void>();
  let storage: CartStorage | null = null;

  const emit = (next: CartState) => {
    state = next;
    try {
      storage?.save(JSON.stringify(state));
    } catch {
      // A full, locked or blocked store only means the cart is not kept after closing the tab.
    }
    for (const l of listeners) l();
  };

  return {
    get: () => state,
    /** Called once when the app or the page starts. */
    attachStorage(s: CartStorage) {
      storage = s;
      let saved: string | null = null;
      try {
        saved = s.load();
      } catch {
        saved = null;
      }
      emit(restoreCart(saved));
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    /** One event per checkout: a service for another event is refused (the screen asks to clear first). */
    add(item: Omit<CartItem, 'key'>): AddResult {
      if (state.items.length >= MAX_CART_ITEMS) return 'full';
      if (state.items.length && state.items[0].request.eventId !== item.request.eventId) return 'otherEvent';
      emit({ ...state, items: [...state.items, { ...item, key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }] });
      return 'added';
    },
    remove(key: string) {
      const items = state.items.filter((i) => i.key !== key);
      emit({ items, bundle: keptBundle(state.bundle, items) });
    },
    setBundle(bundle: CartState['bundle']) {
      emit({ ...state, bundle });
    },
    clear() {
      emit({ items: [], bundle: null });
    },
  };
}

export type Cart = ReturnType<typeof createCart>;

/** A package's "always included" services not yet in the cart: the checkout would refuse it (BUNDLE_INCOMPLETE). */
export function missingBundleServices(bundleItems: { serviceId: string; mandatory: boolean }[], items: Pick<CartItem, 'request'>[]): string[] {
  const inCart = new Set(items.map((i) => i.request.serviceId));
  return bundleItems.filter((i) => i.mandatory && !inCart.has(i.serviceId)).map((i) => i.serviceId);
}
