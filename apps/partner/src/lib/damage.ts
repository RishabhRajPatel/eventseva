// Phase E — damage, missing items and repair: server reads as React Query hooks, the keys mutations
// invalidate, and the small pure helpers the screens share.
//
// The rule from Phase C and D holds here too: **the phone never decides anything the server decides.**
// The helpers below hide a control the server would refuse anyway; they never let one through on the
// phone's own say-so, and every refusal is shown as it came.
import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type {
  DamageCategory, DamageReport, DamageReportPage, RepairStatus, ReportKind, ReportStatus, ResponsibleParty,
} from '@eventseva/app-shared';
import { api } from './api';
import { STALE } from './queries';

const PAGE = 25;

export const DAMAGE_CATEGORIES: DamageCategory[] = [
  'broken', 'torn', 'stained', 'burnt', 'scratched', 'part_missing', 'water_damage', 'soiled', 'other',
];
/** A missing item is not "broken" in any of the above ways; it has its own two reasons. */
export const MISSING_CATEGORIES: DamageCategory[] = ['not_returned', 'lost', 'other'];

export const RESPONSIBLE_PARTIES: ResponsibleParty[] = ['customer', 'vendor', 'driver', 'shared', 'no_fault'];

/** A report still being argued about — the same list the server calls `LIVE`. */
export const LIVE_STATUSES: ReportStatus[] = ['open', 'under_review', 'agreed', 'disputed', 'escalated'];
export const isLive = (status: ReportStatus) => LIVE_STATUSES.includes(status);

export const damageKeys = {
  all: ['damage'] as const,
  list: (status: string) => ['damage', 'list', status] as const,
  report: (id: string) => ['damage', 'report', id] as const,
  forBooking: (bookingId: string) => ['damage', 'booking', bookingId] as const,
};

export function useDamageReports(status: ReportStatus | 'open_only' = 'open_only') {
  return useInfiniteQuery({
    queryKey: damageKeys.list(status),
    queryFn: ({ pageParam }) =>
      api.get<DamageReportPage>('/v1/partner/damage-reports', {
        limit: String(PAGE),
        offset: String(pageParam),
        ...(status === 'open_only' ? { open: 'true' } : { status }),
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length * PAGE : undefined),
    staleTime: STALE.list,
    placeholderData: (prev) => prev,
  });
}

export function useDamageReport(id: string | null) {
  return useQuery({
    queryKey: damageKeys.report(id ?? 'new'),
    queryFn: () => api.get<DamageReport>(`/v1/partner/damage-reports/${id}`),
    enabled: !!id,
    staleTime: STALE.list,
  });
}

export function useBookingDamage(bookingId: string | null, enabled = true) {
  return useQuery({
    queryKey: damageKeys.forBooking(bookingId ?? ''),
    queryFn: async () => (await api.get<{ items: DamageReport[] }>(`/v1/partner/bookings/${bookingId}/damage-reports`)).items,
    enabled: !!bookingId && enabled,
    staleTime: STALE.list,
  });
}

// ---------- what a report can do next ----------

/**
 * How many of a line's counted units are still free to report.
 *
 * The server owns this number and refuses anything above it with `ALREADY_REPORTED`; the form uses
 * it to stop a vendor typing four when three came back, so they are told at the keyboard rather
 * than after a round trip.
 */
export function remainingToReport(reports: DamageReport[], lineId: string, kind: ReportKind, counted: number): number {
  const claimed = reports
    .filter((r) => r.lineId === lineId && r.kind === kind && r.status !== 'withdrawn')
    .reduce((n, r) => n + r.qty, 0);
  return Math.max(0, counted - claimed);
}

/** A finished report is history: no comments, no evidence, no decisions. */
export const canAct = (status: ReportStatus) => isLive(status);

/** Only a damaged item is mended; a missing one is not there to mend. */
export const canRepair = (r: Pick<DamageReport, 'kind' | 'repairStatus' | 'status'>) =>
  r.kind === 'damage' && isLive(r.status) && r.repairStatus !== 'repaired' && r.repairStatus !== 'written_off';

/** The money is asked for once, and only while the report is live. */
export const canCharge = (r: Pick<DamageReport, 'chargeId' | 'status'>) => !r.chargeId && isLive(r.status);

/** A vendor settles their own report — unless it is with the EventSeva team, which decides it. */
export const canResolve = (r: Pick<DamageReport, 'status'>) => isLive(r.status) && r.status !== 'escalated';

/** The next repair step, in the order a workshop actually goes through them. */
export function nextRepair(status: RepairStatus): RepairStatus | null {
  if (status === 'not_required') return 'requested';
  if (status === 'requested') return 'in_progress';
  if (status === 'in_progress') return 'repaired';
  return null;
}

// ---------- labels ----------

export const reportKindLabel = (t: TFunction, kind: ReportKind) => t(`damage.kind.${kind}`);
export const reportStatusLabel = (t: TFunction, status: ReportStatus) => t(`damage.status.${status}`);
export const categoryLabel = (t: TFunction, category: DamageCategory) => t(`damage.category.${category}`);
export const repairLabel = (t: TFunction, status: RepairStatus) => t(`damage.repair.${status}`);
export const partyLabel = (t: TFunction, party: ResponsibleParty) => t(`damage.party.${party}`);

/**
 * What the form checks before sending. The server checks all of it again and is the one that
 * decides; this exists so a vendor is told at the keyboard.
 */
export function checkReport(qty: number | null, remaining: number, description: string): 'qty' | 'tooMany' | 'description' | null {
  if (qty === null || qty < 1) return 'qty';
  if (qty > remaining) return 'tooMany';
  if (description.trim().length < 3) return 'description';
  return null;
}

export function invalidateDamage(qc: QueryClient, opts: { reportId?: string; bookingId?: string } = {}) {
  void qc.invalidateQueries({ queryKey: damageKeys.all });
  if (opts.reportId) void qc.invalidateQueries({ queryKey: damageKeys.report(opts.reportId) });
  if (opts.bookingId) {
    void qc.invalidateQueries({ queryKey: ['booking', opts.bookingId] });
    // A charge raised or waived changes the rental's money; a repair changes the yard.
    void qc.invalidateQueries({ queryKey: ['rental', opts.bookingId] });
  }
  void qc.invalidateQueries({ queryKey: ['inventory'] });
}
