'use client';
// ADM-41b — the "when does it go out" control, shared by composing and editing.
//
// One component so the two forms cannot drift: the warnings an admin needs before scheduling a
// thing that reaches everybody are the same whichever form they are on.
//
// WHAT IT SAYS, AND WHY EACH LINE IS THERE:
//
//  * **The zone.** `datetime-local` is on the browser's clock; `formatDateTime` renders India's.
//    For an admin sitting in Prayagraj those are the same and the line is reassurance; for one
//    abroad they are not, and the line is the difference between 10am and 4:30am.
//  * **24 hours.** `dispatchDue` CANCELS anything more than `STALE_AFTER_HOURS` late rather than
//    sending it — "a late announcement is worse than a missed one". An admin scheduling something
//    for a quiet weekend should know that a server outage means it does not arrive at all.
//  * **The rate limits.** 5 a day and 10 minutes apart are checked when it is SENT, not when it is
//    scheduled, so a scheduled announcement can still be refused at the moment it tries to go.
//  * **Not delivered.** Scheduling is a plan. Nothing here says a message arrived.
import { formatDateTime } from '@eventseva/app-shared';
import { FormField } from '@/components/FormField';
import { browserZone, scheduleError, STALE_AFTER_HOURS, toScheduleIso } from '@/lib/broadcasts';

export function ScheduleWarnings() {
  return (
    <ul className="bare small muted">
      <li>
        More than {STALE_AFTER_HOURS} hours late and the server <b>cancels it instead of sending</b> — a late announcement is
        worse than a missed one.
      </li>
      <li>The daily limit and the ten-minute gap are checked when it goes, so a scheduled one can still be refused then.</li>
      <li>Scheduling only plans the send. Nothing is delivered until it goes out, and even then a push leaving the server is not proof a phone showed it.</li>
    </ul>
  );
}

/** The date box, the zone it is on, and what that moment is in India. */
export function ScheduleAt({
  id,
  value,
  onChange,
  label = 'Send it at',
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  label?: string;
}) {
  const problem = value ? scheduleError(value) : null;
  const iso = value ? toScheduleIso(value) : null;

  return (
    <>
      <FormField
        id={id}
        label={label}
        error={problem ?? undefined}
        hint={`On ${browserZone()} — this computer’s clock.`}
      >
        <input className="input" type="datetime-local" value={value} onChange={(e) => onChange(e.target.value)} />
      </FormField>
      {iso && !problem ? (
        <p className="small muted" data-testid="schedule-ist">
          That is <b>{formatDateTime(iso, 'en')}</b> in India, which is the clock the announcement and every timestamp
          beside it are shown on.
        </p>
      ) : null}
    </>
  );
}
