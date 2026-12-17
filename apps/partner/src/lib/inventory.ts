// Rental items (tent, furniture, utensils …): server reads as React Query hooks, the keys mutations
// invalidate, and the small pure helpers the screens share.
import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type {
  InventoryItem, ItemCategory, ItemCondition, ItemQuality, Language, RentalSettings, RentalView,
  StockAction, StockHistory, StockMovement, StockSummary, StockUtilisation,
} from '@eventseva/app-shared';
import { api } from './api';
import { STALE } from './queries';

export const UNITS = ['piece', 'set', 'pair', 'dozen'] as const;
export const QUALITIES: ItemQuality[] = ['basic', 'standard', 'premium', 'custom'];
export const CONDITIONS: ItemCondition[] = ['new', 'good', 'used', 'needs_repair'];

export const inventoryKeys = {
  all: ['inventory'] as const,
  list: (q: string, categoryId: string | null) => ['inventory', 'list', q, categoryId] as const,
  item: (id: string) => ['inventory', 'item', id] as const,
  movements: (id: string) => ['inventory', 'movements', id] as const,
  summary: (on: string | null) => ['inventory', 'summary', on] as const,
  utilisation: (id: string) => ['inventory', 'utilisation', id] as const,
  categories: ['inventory', 'categories'] as const,
  settings: ['inventory', 'settings'] as const,
  rental: (bookingId: string) => ['rental', bookingId] as const,
};

export function useInventory(q: string, categoryId: string | null) {
  return useQuery({
    queryKey: inventoryKeys.list(q, categoryId),
    queryFn: async () =>
      (await api.get<{ items: InventoryItem[] }>('/v1/partner/inventory', { ...(q.trim() ? { q: q.trim() } : {}), ...(categoryId ? { categoryId } : {}) })).items,
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export function useInventoryItem(id: string | null) {
  return useQuery({
    queryKey: inventoryKeys.item(id ?? 'new'),
    queryFn: () => api.get<InventoryItem>(`/v1/partner/inventory/${id}`),
    enabled: !!id,
    staleTime: STALE.list,
  });
}

/**
 * One item's stock history, a page at a time.
 *
 * The cursor comes back from the server and is passed back untouched — the screen never computes an
 * offset of its own, so a movement recorded while the vendor is scrolling cannot shift a page and
 * hide a row behind it.
 */
export function useMovements(id: string | null) {
  return useInfiniteQuery({
    queryKey: inventoryKeys.movements(id ?? 'new'),
    queryFn: ({ pageParam }) =>
      api.get<StockHistory>(`/v1/partner/inventory/${id}/movements`, { limit: '25', ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!id,
    staleTime: STALE.list,
  });
}

/**
 * The whole yard in one request. `on` names the moment the five numbers describe; left out they
 * describe right now, which for a vendor with everything booked for next week is not the same thing.
 */
export function useStockSummary(on: string | null = null) {
  return useQuery({
    queryKey: inventoryKeys.summary(on),
    queryFn: () => api.get<StockSummary>('/v1/partner/inventory/summary', on ? { on } : {}),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export function useUtilisation(id: string | null) {
  return useQuery({
    queryKey: inventoryKeys.utilisation(id ?? 'new'),
    queryFn: () => api.get<StockUtilisation>(`/v1/partner/inventory/${id}/utilisation`),
    enabled: !!id,
    staleTime: STALE.list,
  });
}

export function useItemCategories() {
  return useQuery({
    queryKey: inventoryKeys.categories,
    queryFn: async () => (await api.get<{ items: ItemCategory[] }>('/v1/partner/item-categories')).items,
    staleTime: STALE.profile,
  });
}

export function useRentalSettings() {
  return useQuery({ queryKey: inventoryKeys.settings, queryFn: () => api.get<RentalSettings>('/v1/partner/rental-settings'), staleTime: STALE.profile });
}

export function useRental(bookingId: string, enabled = true) {
  return useQuery({
    queryKey: inventoryKeys.rental(bookingId),
    queryFn: () => api.get<RentalView>(`/v1/partner/bookings/${bookingId}/rental`),
    enabled,
    staleTime: STALE.list,
  });
}

export function invalidateInventory(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: inventoryKeys.all });
  void qc.invalidateQueries({ queryKey: ['vendor'] });
}

// ---------- labels ----------

export const categoryName = (c: Pick<ItemCategory, 'nameEn' | 'nameHi'>, lang: Language) => (lang === 'hi' ? c.nameHi : c.nameEn);

/** Known units are translated; the vendor's own word is shown as typed. */
export const itemUnit = (t: TFunction, unit: string) => ((UNITS as readonly string[]).includes(unit) ? t(`inventory.units.${unit}`) : unit);

export const qualityLabel = (t: TFunction, item: { quality: ItemQuality; qualityLabel: string | null }) =>
  item.quality === 'custom' && item.qualityLabel ? item.qualityLabel : t(`inventory.quality.${item.quality}`);

/** "₹10 / piece" or "₹400 / piece / day". */
export const priceLabel = (t: TFunction, rupeesText: string, item: { unit: string; rentPer: 'booking' | 'day' | 'hour' }) => {
  const args = { price: rupeesText, unit: itemUnit(t, item.unit) };
  if (item.rentPer === 'day') return t('inventory.pricePerDay', args);
  if (item.rentPer === 'hour') return t('inventory.pricePerHour', args);
  return t('inventory.pricePer', args);
};

/** Whole-number text box → number, or null when empty / not a number. */
export function intOrNull(text: string): number | null {
  const v = text.replace(/\D/g, '');
  return v ? Number(v) : null;
}

/** What the form checks before sending (the server checks again, and is the one that decides). */
export function checkStock(
  total: number | null,
  damaged: number | null,
  maintenance: number | null,
  min: number | null,
  max: number | null,
  minDays: number | null,
  maxDays: number | null,
) {
  const outOfUse = (damaged ?? 0) + (maintenance ?? 0);
  return {
    total: total === null ? 'required' : null,
    repair: total !== null && outOfUse > total ? 'repairTooMany' : null,
    qty: min !== null && max !== null && max < min ? 'maxBelowMin' : null,
    days: minDays !== null && maxDays !== null && maxDays < minDays ? 'maxBelowMin' : minDays !== null && (minDays < 1 || minDays > 60) ? 'daysRange' : null,
  };
}

// ---------- stock actions ----------

/**
 * What the item screen offers, in the order a vendor walks through them. A recount and a write-off
 * both need a reason before the server will take them — the screen asks for it rather than letting
 * the request go and come back refused.
 */
export const STOCK_ACTIONS = [
  { action: 'add', needsNote: false },
  { action: 'remove', needsNote: false },
  { action: 'damage', needsNote: false },
  { action: 'repair', needsNote: false },
  { action: 'maintenance', needsNote: false },
  { action: 'service', needsNote: false },
  { action: 'write_off', needsNote: true },
  { action: 'adjust', needsNote: true },
] as const satisfies readonly { action: StockAction; needsNote: boolean }[];

/**
 * How many units this action can move at most, given where the item's stock currently stands.
 * Returning null means the action does not take a quantity from a pool (adding stock, or naming a
 * counted total), so there is nothing to cap it at beyond the server's own limit.
 */
export function stockCeiling(action: StockAction, item: Pick<InventoryItem, 'totalQty' | 'damagedQty' | 'maintenanceQty'>): number | null {
  const working = item.totalQty - item.damagedQty - item.maintenanceQty;
  switch (action) {
    case 'add':
    case 'adjust':
      return null;
    case 'remove':
    case 'damage':
    case 'maintenance':
      return working;
    case 'repair':
    case 'write_off':
      return item.damagedQty;
    case 'service':
      return item.maintenanceQty;
  }
}

/**
 * One history row in words: "Damaged 3 — 0 → 3". The before and after are only shown when the row
 * has them; a reservation moves no bucket, and rows written before the ledger learned to record
 * them genuinely do not know.
 */
export function movementLabel(t: TFunction, m: Pick<StockMovement, 'kind' | 'qty' | 'prevQty' | 'newQty'>) {
  const what = t(`inventory.moves.${m.kind}`, { n: m.qty });
  return m.prevQty === null || m.newQty === null ? what : `${what} · ${m.prevQty} → ${m.newQty}`;
}

/** Where a rental booking is, in the vendor's next step. */
export type RentalStep = 'prepare' | 'dispatch' | 'deliver' | 'return' | 'verify' | 'done';
export function nextStep(fulfilment: RentalView['fulfilment'], counted: boolean): RentalStep {
  switch (fulfilment) {
    case 'scheduled':
      return 'prepare';
    case 'preparing':
      return 'dispatch';
    case 'dispatched':
      return 'deliver';
    case 'delivered':
      return 'return';
    case 'return_pending':
      return counted ? 'verify' : 'return';
    default:
      return 'done';
  }
}
