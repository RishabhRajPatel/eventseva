// Phase D — deliveries and pickups: the vendor's schedule, the driver's own stops, and the small
// pure helpers both screens share. Server reads are React Query hooks; the keys mutations invalidate
// are at the bottom.
//
// The rule Phase C set holds here too: **the phone never decides anything the server decides.** The
// step helpers below only ever hide a button the server would refuse anyway — they never let one
// through on the phone's own say-so, and every refusal the server sends is shown as it came.
import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type {
  DeliveryPage, DeliveryRun, DriverProfile, DriverTask, DriverTaskPage, RunKind, RunStatus, VendorDriver, VendorResource,
} from '@eventseva/app-shared';
import { api } from './api';
import { STALE } from './queries';

const PAGE = 25;

/** The statuses a trip is still to be done in — the same list the server calls `LIVE`. */
export const LIVE_STATUSES: RunStatus[] = ['scheduled', 'assigned', 'dispatched', 'out_for_delivery'];

export const isLive = (status: RunStatus) => LIVE_STATUSES.includes(status);

export interface RunFilters {
  kind?: RunKind;
  status?: RunStatus;
  from?: string;
  to?: string;
}

export const deliveryKeys = {
  all: ['deliveries'] as const,
  list: (f: RunFilters) => ['deliveries', 'list', f.kind ?? '', f.status ?? '', f.from ?? '', f.to ?? ''] as const,
  run: (id: string) => ['deliveries', 'run', id] as const,
  forBooking: (bookingId: string) => ['deliveries', 'booking', bookingId] as const,
  drivers: ['deliveries', 'drivers'] as const,
  resources: (kind: string) => ['deliveries', 'resources', kind] as const,
  driverMe: ['driver', 'me'] as const,
  tasks: (done: boolean) => ['driver', 'tasks', done] as const,
  task: (id: string) => ['driver', 'task', id] as const,
};

/**
 * The vendor's schedule.
 *
 * Offset paging, not keyset — unlike the stock history, a schedule is read a day at a time with a
 * filter rather than scrolled back through a year, and the server reports `total` so the screen can
 * say how many trips the day holds without counting them itself.
 */
export function useDeliveries(filters: RunFilters = {}) {
  return useInfiniteQuery({
    queryKey: deliveryKeys.list(filters),
    queryFn: ({ pageParam }) =>
      api.get<DeliveryPage>('/v1/partner/deliveries', {
        limit: String(PAGE),
        offset: String(pageParam),
        ...(filters.kind ? { kind: filters.kind } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length * PAGE : undefined),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export function useDelivery(id: string | null) {
  return useQuery({
    queryKey: deliveryKeys.run(id ?? 'new'),
    queryFn: () => api.get<DeliveryRun>(`/v1/partner/deliveries/${id}`),
    enabled: !!id,
    staleTime: STALE.list,
  });
}

/** Every trip planned for one booking, the failed attempts included. */
export function useBookingDeliveries(bookingId: string | null, enabled = true) {
  return useQuery({
    queryKey: deliveryKeys.forBooking(bookingId ?? ''),
    queryFn: async () => (await api.get<{ items: DeliveryRun[] }>(`/v1/partner/bookings/${bookingId}/deliveries`)).items,
    enabled: !!bookingId && enabled,
    staleTime: STALE.list,
  });
}

export function useDrivers() {
  return useQuery({
    queryKey: deliveryKeys.drivers,
    queryFn: async () => (await api.get<{ items: VendorDriver[] }>('/v1/partner/drivers')).items,
    staleTime: STALE.profile,
  });
}

/**
 * The vendor's vehicles or helpers, for the pickers on a trip.
 *
 * Drivers come from `/v1/partner/drivers` instead, which carries what is needed to *choose* one —
 * whether they can open the app, what they are on right now, and when they are next out.
 */
export function useResources(kind: 'vehicle' | 'staff') {
  return useQuery({
    queryKey: deliveryKeys.resources(kind),
    queryFn: async () => (await api.get<{ items: VendorResource[] }>('/v1/partner/resources', { kind })).items,
    staleTime: STALE.profile,
  });
}

// ---------- driver mode ----------

/**
 * Whether this account is a driver for anyone.
 *
 * A vendor's own account is normally not, so a 403 here is an ordinary answer rather than a fault —
 * it is turned into "not a driver" instead of an error banner on the home screen.
 */
export function useDriverProfile(enabled = true) {
  return useQuery({
    queryKey: deliveryKeys.driverMe,
    queryFn: async () => {
      try {
        return await api.get<DriverProfile>('/v1/driver/me');
      } catch {
        return { isDriver: false, items: [] } satisfies DriverProfile;
      }
    },
    enabled,
    staleTime: STALE.profile,
  });
}

export function useDriverTasks(done = false) {
  return useInfiniteQuery({
    queryKey: deliveryKeys.tasks(done),
    queryFn: ({ pageParam }) =>
      api.get<DriverTaskPage>('/v1/driver/tasks', { limit: String(PAGE), offset: String(pageParam), ...(done ? { done: 'true' } : {}) }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length * PAGE : undefined),
    staleTime: STALE.list,
  });
}

export function useDriverTask(id: string | null) {
  return useQuery({
    queryKey: deliveryKeys.task(id ?? 'new'),
    queryFn: () => api.get<DriverTask>(`/v1/driver/tasks/${id}`),
    enabled: !!id,
    staleTime: STALE.list,
  });
}

// ---------- what the trip can do next ----------

export type RunStep = 'assign' | 'dispatch' | 'start' | 'confirm' | 'fail' | 'cancel' | 'retry' | null;

/**
 * The one action that moves this trip forward, or null when it is finished.
 *
 * A **pickup has nothing to dispatch** — there is no stock in the yard to count out, the items are
 * already at the venue — so it goes from assigned straight to start. The server refuses a dispatch
 * on a pickup with `RUN_KIND`; this is the screen agreeing with it rather than offering a button
 * that cannot work.
 */
export function nextStep(run: { kind: RunKind; status: RunStatus; driver?: unknown }): RunStep {
  switch (run.status) {
    case 'scheduled':
      return 'assign';
    case 'assigned':
      return run.kind === 'pickup' ? 'start' : 'dispatch';
    case 'dispatched':
      return 'start';
    case 'out_for_delivery':
      return 'confirm';
    case 'failed':
      return 'retry';
    default:
      return null;
  }
}

/**
 * Can this trip still be called off?
 *
 * Only before it leaves. Once a lorry is on the road the stock is genuinely somewhere else, and the
 * honest record of a trip that did not work is a **failure with a reason**, not a cancellation that
 * pretends it never happened. The server says `RUN_UNDERWAY`; this hides the button first.
 */
export const canCancel = (status: RunStatus) => status === 'scheduled' || status === 'assigned';

/** The window, the address and the driver can be edited right up to the moment it leaves. */
export const canEdit = (status: RunStatus) => status === 'scheduled' || status === 'assigned' || status === 'dispatched';

/** A trip that has left can still fail; one that never started cannot. */
export const canFail = (status: RunStatus) => status === 'dispatched' || status === 'out_for_delivery';

// ---------- labels ----------

export const runStatusLabel = (t: TFunction, status: RunStatus) => t(`delivery.status.${status}`);

export const runKindLabel = (t: TFunction, kind: RunKind) => t(`delivery.kind.${kind}`);

/**
 * "8:00 – 11:00 am" for a window inside one day, and the date on both sides when it crosses midnight
 * — a pickup booked for 11 pm to 1 am is two dates, and showing one would send a driver on the wrong
 * day.
 */
export function windowLabel(from: string, to: string, lang: string): string {
  const a = new Date(from);
  const b = new Date(to);
  const locale = lang === 'hi' ? 'hi-IN' : 'en-IN';
  const opts = { timeZone: 'Asia/Kolkata' } as const;
  const day = (d: Date) => d.toLocaleDateString(locale, { ...opts, day: 'numeric', month: 'short' });
  const time = (d: Date) => d.toLocaleTimeString(locale, { ...opts, hour: 'numeric', minute: '2-digit' });
  return day(a) === day(b) ? `${day(a)}, ${time(a)} – ${time(b)}` : `${day(a)} ${time(a)} – ${day(b)} ${time(b)}`;
}

/** A window that has already closed on a trip still to be done: the vendor is late, and should see it. */
export function isOverdue(run: { windowTo: string; status: RunStatus }, now = Date.now()): boolean {
  return isLive(run.status) && new Date(run.windowTo).getTime() < now;
}

// ---------- what the form checks before sending ----------

/**
 * The server checks all of this again and is the one that decides; this is only so a vendor is told
 * at the keyboard rather than after a round trip.
 */
export function checkWindow(from: Date | null, to: Date | null): 'required' | 'order' | 'tooLong' | null {
  if (!from || !to) return 'required';
  if (to.getTime() <= from.getTime()) return 'order';
  if (to.getTime() - from.getTime() > 24 * 3_600_000) return 'tooLong';
  return null;
}

// ---------- invalidation ----------

/**
 * After anything that moves a trip. The booking is invalidated too: dispatching and confirming move
 * the rental's own `fulfilment`, and the booking screen would otherwise still show the step before.
 */
export function invalidateDeliveries(qc: QueryClient, opts: { runId?: string; bookingId?: string } = {}) {
  void qc.invalidateQueries({ queryKey: deliveryKeys.all });
  void qc.invalidateQueries({ queryKey: ['driver'] });
  if (opts.runId) void qc.invalidateQueries({ queryKey: deliveryKeys.run(opts.runId) });
  if (opts.bookingId) {
    void qc.invalidateQueries({ queryKey: ['booking', opts.bookingId] });
    void qc.invalidateQueries({ queryKey: ['rental', opts.bookingId] });
  }
  // Dispatch and a verified return both move stock, so the yard's five numbers are stale now.
  void qc.invalidateQueries({ queryKey: ['inventory'] });
}
