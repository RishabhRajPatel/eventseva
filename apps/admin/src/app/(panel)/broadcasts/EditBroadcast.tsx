'use client';
// ADM-41 — editing an announcement that has not gone out.
//
// `PATCH /v1/admin/broadcasts/:id` had no caller: a draft could be written, sent or cancelled, and
// never corrected. A typo in one of four fields meant cancelling and composing it again.
//
// **The server decides what is editable, and says so:** `update()` refuses anything that is not
// `draft` or `scheduled` with `BROADCAST_STATE`. This dialog is only ever opened for those two, so
// the refusal should not be reachable — and the copy for it is already in `BROADCAST_ERRORS` for
// the case where somebody else sends or cancels while this is open.
//
// **`scheduledAt` is not sent.** The server reads the field's presence as an instruction: absent
// leaves the schedule alone, `null` makes it a draft, a date makes it scheduled. Sending it while
// editing text would quietly un-schedule a scheduled announcement.
import { useState } from 'react';
import { formatDateTime } from '@eventseva/app-shared';
import { FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { api } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import {
  BODY_MAX, BROADCAST_ERRORS, broadcastPath, canClearSchedule, formFrom, isUnedited, scheduleError, schedulePatch,
  TITLE_MAX, toLocalInput, toUpdateBody, validate,
  type Audience, type Broadcast, type BroadcastForm, type ScheduleChoice,
} from '@/lib/broadcasts';
import type { CouponLookup } from '@/lib/coupons';
import { ScheduleAt, ScheduleWarnings } from './ScheduleFields';

const describe = (e: unknown) => (isApiError(e) ? (BROADCAST_ERRORS[e.code] ?? null) : null);

export function EditBroadcast({
  broadcast,
  lookup,
  onClose,
  onDone,
}: {
  broadcast: Broadcast;
  lookup: CouponLookup | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  // Seeded from what the server currently holds, so the admin edits the real thing.
  const [form, setForm] = useState<BroadcastForm>(() => formFrom(broadcast));
  /**
   * ADM-41b. **`keep` is the default and must stay the default.** It sends no `scheduledAt` at
   * all, which is the only way the server leaves the schedule and the status alone — the whole
   * reason a text edit cannot unschedule anything.
   */
  const [mode, setMode] = useState<ScheduleChoice['mode']>('keep');
  const [at, setAt] = useState(() => toLocalInput(broadcast.scheduledAt));
  const choice: ScheduleChoice = mode === 'set' ? { mode: 'set', at } : mode === 'clear' ? { mode: 'clear' } : { mode: 'keep' };
  const whenProblem = mode === 'set' ? scheduleError(at) : null;
  const errors = validate(form);
  const unchanged = isUnedited(broadcast, form) && mode === 'keep';
  const set = <K extends keyof BroadcastForm>(key: K, value: BroadcastForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const toggle = (key: 'cityIds' | 'categoryIds', id: number) =>
    set(key, form[key].includes(id) ? form[key].filter((x) => x !== id) : [...form[key], id]);

  return (
    <FormDialog
      title="Edit this announcement"
      confirmLabel="Save changes"
      busyLabel="Saving…"
      valid={Object.keys(errors).length === 0 && !unchanged && whenProblem === null}
      describeError={describe}
      // The scheduling choice is merged in as its own object: `keep` contributes no key at all.
      onConfirm={() => api.patch(broadcastPath(broadcast.id), { ...toUpdateBody(form), ...schedulePatch(choice) })}
      successMessage={
        mode === 'clear'
          ? 'Saved, and the schedule is cleared — it is a draft again and will not go out on its own.'
          : mode === 'set'
            ? 'Saved and scheduled. It goes out on its own at that time.'
            : 'Saved. Preview it again before sending — the audience may have changed with it.'
      }
      onClose={onClose}
      onDone={onDone}
    >
      {(tried) => (
        <>
          <p className="small muted">
            {broadcast.status === 'scheduled'
              ? 'This is scheduled. Editing the wording does not change when it goes out.'
              : 'This is a draft. Nothing has gone out yet.'}
          </p>

          <FormField id="bc-edit-audience" label="Who it goes to">
            <select className="select" value={form.audience} onChange={(e) => set('audience', e.target.value as Audience)}>
              <option value="customers">Customers</option>
              <option value="vendors">Vendors</option>
            </select>
          </FormField>

          <FormField id="bc-edit-title-en" label="Title (English)" error={tried ? errors.titleEn : undefined} hint={`${form.titleEn.length}/${TITLE_MAX}`}>
            <input className="input" value={form.titleEn} onChange={(e) => set('titleEn', e.target.value)} maxLength={TITLE_MAX + 20} />
          </FormField>
          <FormField id="bc-edit-title-hi" label="शीर्षक (हिन्दी)" error={tried ? errors.titleHi : undefined} hint={`${form.titleHi.length}/${TITLE_MAX}`}>
            <input className="input" value={form.titleHi} onChange={(e) => set('titleHi', e.target.value)} maxLength={TITLE_MAX + 20} />
          </FormField>
          <FormField id="bc-edit-body-en" label="Message (English)" error={tried ? errors.bodyEn : undefined} hint={`${form.bodyEn.length}/${BODY_MAX}`}>
            <textarea className="input" rows={3} value={form.bodyEn} onChange={(e) => set('bodyEn', e.target.value)} maxLength={BODY_MAX + 50} />
          </FormField>
          <FormField
            id="bc-edit-body-hi"
            label="संदेश (हिन्दी)"
            error={tried ? errors.bodyHi : undefined}
            hint={`${form.bodyHi.length}/${BODY_MAX} · Both languages are required, the same as when it was written.`}
          >
            <textarea className="input" rows={3} value={form.bodyHi} onChange={(e) => set('bodyHi', e.target.value)} maxLength={BODY_MAX + 50} />
          </FormField>

          <fieldset className="field">
            <legend>Cities</legend>
            <p className="hint">Tick none to reach every city.</p>
            <div className="check-grid">
              {(lookup?.cities ?? []).map((c) => (
                <label key={c.id} className="check">
                  <input type="checkbox" checked={form.cityIds.includes(c.id)} onChange={() => toggle('cityIds', c.id)} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="field">
            <legend>Categories</legend>
            <p className="hint">Tick none to reach every category.</p>
            <div className="check-grid">
              {(lookup?.categories ?? []).map((c) => (
                <label key={c.id} className="check">
                  <input type="checkbox" checked={form.categoryIds.includes(c.id)} onChange={() => toggle('categoryIds', c.id)} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* ADM-41b. "Leave it as it is" is first and selected, so doing nothing here sends
              nothing — a correction to a typo can never move the send time. */}
          <fieldset className="field">
            <legend>When it goes out</legend>
            <p className="hint">
              {broadcast.scheduledAt
                ? `Scheduled for ${formatDateTime(broadcast.scheduledAt, 'en')} India time.`
                : 'No schedule — this is a draft and will only go when somebody sends it.'}
            </p>
            <label className="check">
              <input type="radio" name="bc-when" checked={mode === 'keep'} onChange={() => setMode('keep')} />
              <span>Leave it as it is</span>
            </label>
            <label className="check">
              <input type="radio" name="bc-when" checked={mode === 'set'} onChange={() => setMode('set')} />
              <span>{broadcast.scheduledAt ? 'Change the time' : 'Send it automatically at a set time'}</span>
            </label>
            {canClearSchedule(broadcast) ? (
              <label className="check">
                <input type="radio" name="bc-when" checked={mode === 'clear'} onChange={() => setMode('clear')} />
                <span>Clear the schedule — back to a draft</span>
              </label>
            ) : null}

            {mode === 'set' ? (
              <>
                <ScheduleAt id="bc-edit-when" value={at} onChange={setAt} />
                <ScheduleWarnings />
              </>
            ) : null}
            {mode === 'clear' ? (
              <p className="small" role="status">
                It becomes a draft again and will not go out on its own. Nothing is sent and nothing is cancelled — the
                announcement stays exactly as written.
              </p>
            ) : null}
          </fieldset>

          {unchanged ? <p className="small muted">Nothing to save — this is what the announcement already says.</p> : null}
        </>
      )}
    </FormDialog>
  );
}
