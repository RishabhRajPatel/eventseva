// Which vendors the customer is holding side by side.
//
// Kept in memory rather than on the server, and deliberately so: a comparison is a handful of ids
// somebody is weighing for ten minutes. Storing it would add a thing to own, expire and leak, and
// the one part that genuinely cannot live on the phone — whether a vendor is free on the date — is
// asked of the API every time anyway.
//
// Module-level, not screen-level, so the selection survives walking from search to a vendor page
// and back. Same `useSyncExternalStore` idiom as the cart.
import { useSyncExternalStore } from 'react';

/** Four fits on a phone and is as many as anyone actually weighs at once; the API refuses more. */
export const MAX_COMPARE = 4;

let ids: readonly string[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const compare = {
  get: () => ids,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  has: (id: string) => ids.includes(id),
  isFull: () => ids.length >= MAX_COMPARE,
  /** Returns false when the list is already full, so the caller can say so rather than fail silently. */
  add(id: string): boolean {
    if (ids.includes(id)) return true;
    if (ids.length >= MAX_COMPARE) return false;
    ids = [...ids, id];
    emit();
    return true;
  },
  remove(id: string) {
    if (!ids.includes(id)) return;
    ids = ids.filter((x) => x !== id);
    emit();
  },
  toggle(id: string): boolean {
    if (ids.includes(id)) { compare.remove(id); return true; }
    return compare.add(id);
  },
  clear() {
    if (!ids.length) return;
    ids = [];
    emit();
  },
};

export function useCompare() {
  return useSyncExternalStore(compare.subscribe, compare.get, compare.get);
}
