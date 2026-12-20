'use client';
// ADM-30b — "Take this case", for the dispute case file and the risk case file.
//
// One component because the two routes take the same body and the same decision sits behind both:
// is it mine, nobody's, or somebody else's. Keeping them together is what stops one of the two
// screens quietly becoming a silent takeover later.
import { ActionDialog } from '@/components/dialogs';
import { useShell } from '@/components/ShellContext';
import { api } from '@/lib/api';
import { assignBody, canTakeCase, ownershipOf, takeLabel, type Ownership } from '@/lib/case-ownership';
import { useState } from 'react';

export function TakeCase({
  path,
  assignedTo,
  assignedToEmail,
  what,
  onDone,
}: {
  /** The assign route for this case, built by its own module. */
  path: string;
  assignedTo: string | null | undefined;
  assignedToEmail?: string | null;
  /** "dispute" or "case" — the word the copy uses. */
  what: string;
  onDone: () => void;
}) {
  const { session } = useShell();
  const me = session.admin;
  const [open, setOpen] = useState(false);
  const ownership: Ownership = ownershipOf(assignedTo, me.id);

  if (!canTakeCase(ownership)) {
    return (
      <p className="small muted" data-testid="take-case-mine">
        You are holding this {what} ({me.email}).
      </p>
    );
  }

  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        {takeLabel(ownership, assignedToEmail)}
      </button>

      {open ? (
        <ActionDialog
          title={ownership === 'theirs' ? `Take this ${what} from ${assignedToEmail ?? 'its current owner'}?` : `Take this ${what}?`}
          tone={ownership === 'theirs' ? 'danger' : 'primary'}
          confirmLabel="Take it"
          busyLabel="Taking…"
          cancelLabel="Leave it"
          description={
            <>
              <p>
                It becomes yours — <b>{me.email}</b> — and the change is recorded against your name.
              </p>
              {/* Said before the press: both services overwrite the owner without complaint. */}
              {ownership === 'theirs' ? (
                <p>
                  <b>{assignedToEmail ?? 'The current owner'} will no longer be holding it.</b> They are not told, so say
                  so yourself if they are mid-way through.
                </p>
              ) : null}
              <p className="small muted">
                Nothing else changes: no status moves, nobody is notified, and it can be taken by somebody else
                afterwards in the same way. There is no way to hand it back to nobody.
              </p>
            </>
          }
          onConfirm={() => api.post(path, assignBody(me.id))}
          successMessage={`Yours now. The ${what} is assigned to ${me.email}.`}
          onClose={() => setOpen(false)}
          onDone={onDone}
        />
      ) : null}
    </>
  );
}
