'use client';
// ADM-36 — set which service categories a city is open for.
//
// The rule this screen must not get wrong: **no ticks means the city is open for EVERYTHING.**
// `city_categories` stores the restriction, so an empty list is the absence of one. Rendering it
// as "nothing selected" would tell an admin their city sells no services when in fact it sells
// all of them — and one careless "Save" on that reading would restrict a city to nothing.
//
// Coverage is enforced server-side (GET /v1/categories?cityId= filters by it; vendor registration
// refuses CATEGORY_NOT_IN_CITY), and until now the panel could not set it at all.
import { useState } from 'react';
import { Button } from '@/components/Button';
import { useShell } from '@/components/ShellContext';
import { QueryView } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useBusy } from '@/hooks/useBusy';
import { api } from '@/lib/api';
import {
  coverageBody, coveragePath, cityPath, describeSelection, isRestricted, isUnchanged, selectionFrom,
  toggleCategory, vendorsLosingCoverage, type AdminCityDetail, type CoverageSaved,
} from '@/lib/city-coverage';
import { describeError, isApiError } from '@/lib/errors';

/**
 * The one call this feature makes by hand. The read goes through `useApiQuery` below, which is why
 * there is no `getCity` here — there was one, unused, and it has been removed.
 */
const putCoverage = (id: number, selected: number[]) => api.put<CoverageSaved>(coveragePath(id), coverageBody(selected));

export function CityCoverage({ cityId, cityName, onClose }: { cityId: number; cityName: string; onClose: () => void }) {
  const { toast } = useShell();
  const state = useApiQuery<AdminCityDetail>(cityPath(cityId));
  const [selected, setSelected] = useState<number[] | null>(null);
  const [saving, run] = useBusy();

  // Seed the form from the server once its answer arrives, and re-seed after a save reloads it.
  //
  // Done while rendering rather than in an effect — React's "adjusting state when props change".
  // Dropping the local edit is the whole job: `chosen` below already falls back to
  // `selectionFrom(detail)`, so the value rendered is identical to the one the effect used to
  // assign, without the extra commit-then-rerender the effect caused.
  //
  // The `state.data` guard is the old effect's, kept deliberately: a reload that FAILS reports a
  // new `receivedAt` with no data, and an admin's unsaved ticks must not be thrown away by a
  // request that brought nothing back to replace them with.
  const [seededAt, setSeededAt] = useState<number | undefined>(undefined);
  if (state.data && state.receivedAt !== seededAt) {
    setSeededAt(state.receivedAt);
    setSelected(null);
  }

  function save(detail: AdminCityDetail, chosen: number[]) {
    void run(async () => {
      try {
        // Nothing is claimed until the server answers; `restricted` below is ITS word, not ours.
        const saved = await putCoverage(cityId, chosen);
        toast.success(
          saved.restricted
            ? `${cityName} is now open for ${saved.categoryIds.length} of ${detail.coverage.length} categories.`
            : `${cityName} is open for all categories again.`,
        );
        state.reload();
      } catch (err) {
        toast.error(
          isApiError(err) && err.code === 'CATEGORY_UNKNOWN'
            ? 'One of those categories is no longer active. Close this and open it again to get the current list.'
            : describeError(err),
        );
        // A stale list is the likely cause, so re-read rather than leave the form asserting
        // something the server has already rejected.
        if (isApiError(err) && (err.code === 'CATEGORY_UNKNOWN' || err.code === 'NOT_FOUND')) state.reload();
      }
    });
  }

  return (
    <section className="box stack" aria-labelledby="coverage-title" data-testid="city-coverage">
      <div className="btn-row" style={{ justifyContent: 'space-between' }}>
        <h2 id="coverage-title">Services offered in {cityName}</h2>
        <button type="button" className="btn btn-small" onClick={onClose} disabled={saving}>
          Close
        </button>
      </div>

      <QueryView state={state} skeleton={<p className="small muted">Loading categories…</p>}>
        {(detail) => {
          const chosen = selected ?? selectionFrom(detail);
          const total = detail.coverage.length;
          const closing = vendorsLosingCoverage(detail, chosen);
          const unchanged = isUnchanged(detail, chosen);

          return (
            <>
              <p className="small muted">{describeSelection(chosen, total)}</p>
              {!isRestricted(chosen) ? (
                <p className="small">
                  <strong>No restriction.</strong> Tick categories only to narrow what {cityName} offers. Leaving every
                  box empty is what an open city looks like — it is not the same as offering nothing.
                </p>
              ) : null}

              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {detail.coverage.map((c) => {
                  const on = chosen.includes(c.id);
                  return (
                    <li key={c.id}>
                      <label className="btn-row" style={{ gap: '0.6rem', alignItems: 'baseline' }}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={saving}
                          aria-label={`${c.name} in ${cityName}`}
                          onChange={() => setSelected(toggleCategory(chosen, c.id))}
                        />
                        <span className="cell-main">{c.name}</span>
                        <span className="cell-sub">
                          {c.vendors === 1 ? '1 approved vendor' : `${c.vendors} approved vendors`}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>

              {/* Said before the press, not after: these vendors keep their profiles and their
                  existing bookings — coverage governs new business only. */}
              {closing > 0 ? (
                <p className="small" role="status">
                  {closing === 1 ? '1 approved vendor is' : `${closing} approved vendors are`} in categories you are
                  about to close. They keep their profiles and bookings; coverage governs new business.
                </p>
              ) : null}

              <div className="btn-row">
                <Button
                  type="button"
                  className="btn btn-primary"
                  busy={saving}
                  busyLabel="Saving…"
                  disabled={unchanged}
                  onClick={() => save(detail, chosen)}
                >
                  Save coverage
                </Button>
                <button type="button" className="btn" disabled={saving || unchanged} onClick={() => setSelected(selectionFrom(detail))}>
                  Undo changes
                </button>
                {detail.restricted ? (
                  <button type="button" className="btn btn-outline-royal" disabled={saving} onClick={() => setSelected([])}>
                    Open for all categories
                  </button>
                ) : null}
              </div>
              {unchanged ? <p className="small muted">Nothing to save — this is what the city already has.</p> : null}
            </>
          );
        }}
      </QueryView>
    </section>
  );
}
