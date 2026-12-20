'use client';
// ADM-36 (remaining) — removing a city.
//
// `DELETE /v1/admin/cities/:id` is `@AdminRoles('super')` and is written to REFUSE far more often
// than it succeeds. Before deleting anything it counts `vendors`, `users`, `events` and
// `coupon_cities` pointing at the city, and if any is non-zero it throws `CITY_IN_USE` (409) with
// the counts attached and a message naming them. Its own comment says why:
//
//     "**A city with history is never deleted.** … `events.city_id` and `vendors.city_id` are how
//      an old booking knows where it happened, and deleting the row either breaks that or silently
//      rewrites history. So this refuses, names exactly what is in the way, and points at
//      deactivation instead."
//
// TWO THINGS THIS DIALOG MUST NOT DO:
//
//  1. **Claim the delete will work.** The panel cannot tell. `GET /cities/:id` reports no coupon
//     count at all, and its `users` figure excludes soft-deleted accounts while the refusal test
//     counts them. So the counts shown below are "what we can see", never "what will happen", and
//     the server has the last word.
//  2. **Offer an undo.** There is no soft delete — the row is gone, and `city_categories` with it.
//     Re-adding the city would mint a NEW id, so every link, bookmark and audit row pointing at
//     the old one would still be broken. Every other destructive action in this panel offers an
//     undo; this one says plainly that it cannot.
import { ActionDialog } from '@/components/dialogs';
import { useApiQuery } from '@/hooks/useApiQuery';
import { api } from '@/lib/api';
import {
  cityPath, describeReferences, knownReferences, referencesFromError, type AdminCityDetail,
} from '@/lib/city-coverage';
import { isApiError } from '@/lib/errors';

export function DeleteCity({
  cityId,
  cityName,
  onClose,
  onDone,
}: {
  cityId: number;
  cityName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  // The same detail call the coverage editor makes, for the counts. Its absence is not fatal:
  // without it the dialog simply says less, and the server still decides.
  const detail = useApiQuery<AdminCityDetail>(cityPath(cityId));
  const refs = detail.data ? knownReferences(detail.data.counts) : [];

  return (
    <ActionDialog
      title={`Delete ${cityName}?`}
      tone="danger"
      confirmLabel="Delete city"
      busyLabel="Deleting…"
      cancelLabel="Keep it"
      description={
        <>
          <p>
            <b>This cannot be undone.</b> The city row is removed along with its service-coverage list. Adding {cityName} again
            later would create a different city, so anything already pointing at this one stays broken.
          </p>
          {detail.loading ? (
            <p className="small muted">Checking what points at {cityName}…</p>
          ) : refs.length ? (
            <p role="status">
              EventSeva can see <b>{describeReferences(refs)}</b> in {cityName}. The server will refuse this — hide the city
              instead, which keeps every record working.
            </p>
          ) : (
            <p className="small muted">
              Nothing is visible against {cityName} here. That is not a promise: coupon restrictions are not shown on this
              screen and closed accounts still count, so the server checks again and may still refuse.
            </p>
          )}
          <p className="small muted">Deleting only ever works for a city nothing has used — a typo, or a market dropped before anybody signed up.</p>
        </>
      }
      onConfirm={() => api.delete(`/v1/admin/cities/${cityId}`)}
      successMessage={`${cityName} deleted.`}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/**
 * The counts on a `CITY_IN_USE` refusal, for a toast beside the server's own sentence.
 *
 * Exported for the view, which shows it when the dialog's inline error is not enough — notably the
 * `coupons` figure, which appears nowhere else in the panel.
 */
export function describeRefusal(error: unknown): string | null {
  if (!isApiError(error) || error.code !== 'CITY_IN_USE') return null;
  const refs = referencesFromError(error.details);
  return refs.length ? describeReferences(refs) : null;
}
