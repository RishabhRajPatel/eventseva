'use client';
// ADM-29b — opening a dispute case from the booking it is about.
//
// `POST /v1/admin/dispute-cases/bookings/:bookingId` had no caller: a case could only ever start
// in the Customer or Partner app. The controller calls this route *"Opening one on somebody's
// behalf — a phone call that turns into a case."* It is `@AdminRoles('support', 'finance')` with
// no `@StepUp`.
//
// FOUR THINGS THE CONTRACT DECIDES:
//
//  1. **OPENING ONE TELLS BOTH SIDES.** `tellOtherSide` ends with "Opened by the team: both sides
//     hear" and notifies the customer AND the vendor. That is an outward-facing effect on two real
//     people, so the confirmation says so before the button is pressed, not after.
//  2. **THE SERVER WILL NOT REFUSE A SECOND CASE ON THIS BOOKING.** The `DISPUTE_EXISTS` conflict
//     comes from unique indexes on `charge_id` and `damage_report_id`; a booking-level case sends
//     neither. So the open cases are listed as a WARNING and nothing is blocked — inventing a
//     uniqueness rule the API does not have would be worse than the duplicate it prevents.
//  3. **NO `chargeId` OR `damageReportId`.** Both are optional on the DTO and both must belong to
//     this booking; the booking payload carries neither list, so there is nothing real to pick.
//  4. **NO STATE IS SET AND NOBODY IS ASSIGNED.** The case opens in whatever state the server
//     gives it. Assigning, evidence, review and the decision all stay on the Disputes queue.
import Link from 'next/link';
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { EmptyState, QueryView, StatusPill } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { api } from '@/lib/api';
import {
  bookingDisputesQuery, DISPUTE_KIND_LABELS, DISPUTE_KINDS, DISPUTE_STATUS, EMPTY_OPEN, liveCasesOn,
  OPEN_DETAILS, OPEN_SUBJECT, openDisputeErrors, openDisputePath, RAISED_BY, toOpenBody,
  type DisputeCase, type DisputeCasePage, type DisputeKind, type OpenDisputeForm,
} from '@/lib/dispute-cases';
import { rupeesToPaise } from '@/lib/money';
import { canView, type AdminRole } from '@/lib/roles';

export function BookingDisputes({ bookingId, role }: { bookingId: string; role: AdminRole }) {
  const state = useApiQuery<DisputeCasePage>('/v1/admin/dispute-cases', bookingDisputesQuery(bookingId));
  const [form, setForm] = useState<OpenDisputeForm>(EMPTY_OPEN);
  const [confirming, setConfirming] = useState(false);
  const set = (patch: Partial<OpenDisputeForm>) => setForm((f) => ({ ...f, ...patch }));
  const problems = openDisputeErrors(form, rupeesToPaise);
  const ready = Object.keys(problems).length === 0;
  const queue = canView(role, 'disputes');

  return (
    <section className="box stack" aria-labelledby="booking-disputes-title" data-testid="booking-disputes">
      <div className="section-head">
        <h2 id="booking-disputes-title">Disputes on this booking</h2>
        <span className="small muted">Opening one only records the argument — deciding it is on the Disputes queue</span>
      </div>

      <QueryView state={state} skeleton={<p className="small muted">Loading disputes…</p>}>
        {(data) => {
          const live = liveCasesOn(data);
          return (
            <>
              {live.length === 0 ? (
                <EmptyState title="Nothing in dispute">
                  Neither side has raised an argument about this booking.
                </EmptyState>
              ) : (
                <>
                  <p className="small" role="status">
                    {live.length === 1 ? 'A dispute is already open on this booking.' : `${live.length} disputes are already open on this booking.`}{' '}
                    {/* Stated, not enforced: the server has no uniqueness rule per booking. */}
                    Another can still be opened — the server does not refuse it — but two files about one argument give two answers.
                  </p>
                  <ul className="stack-sm">
                    {live.map((d) => (
                      <CaseLine key={d.id} d={d} />
                    ))}
                  </ul>
                </>
              )}

              <h3>Open a dispute on their behalf</h3>
              <p className="small muted">
                For the call that turns into a case. <b>Both the customer and the vendor are told as soon as it opens</b>, in
                their own language.
              </p>

              <FormField id="dispute-kind" label="What it is about" error={form.kind ? problems.kind : undefined}>
                <select className="select" value={form.kind} onChange={(e) => set({ kind: e.target.value as DisputeKind | '' })}>
                  <option value="">Choose one…</option>
                  {DISPUTE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {DISPUTE_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField id="dispute-subject" label="Subject" error={form.subject ? problems.subject : undefined} hint={`${form.subject.length}/${OPEN_SUBJECT.max}`}>
                <input
                  className="input"
                  maxLength={OPEN_SUBJECT.max}
                  value={form.subject}
                  placeholder="One line — what the argument is"
                  onChange={(e) => set({ subject: e.target.value })}
                />
              </FormField>

              <FormField id="dispute-details" label="What happened" error={form.details ? problems.details : undefined} hint={`${form.details.length}/${OPEN_DETAILS.max}`}>
                <textarea
                  className="input"
                  rows={4}
                  maxLength={OPEN_DETAILS.max}
                  value={form.details}
                  placeholder="What the caller said, in their words where you can"
                  onChange={(e) => set({ details: e.target.value })}
                />
              </FormField>

              <FormField
                id="dispute-amount"
                label="Amount in dispute (optional)"
                error={form.amount ? problems.amount : undefined}
                hint="Leave empty when no figure is being argued about — most service disputes have none."
              >
                <input className="input" inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
              </FormField>

              <div className="btn-row">
                <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => setConfirming(true)}>
                  Open dispute
                </button>
              </div>
              {!ready && (form.kind || form.subject || form.details) ? (
                <p className="small muted">Choose what it is about and fill both boxes to continue.</p>
              ) : null}

              {confirming ? (
                <ActionDialog
                  title="Open this dispute?"
                  tone="primary"
                  confirmLabel="Open dispute"
                  busyLabel="Opening…"
                  cancelLabel="Go back"
                  description={
                    <>
                      <p>
                        Records a <b>{DISPUTE_KIND_LABELS[form.kind as DisputeKind]?.toLowerCase()}</b> dispute on this
                        booking, with your name against it.
                      </p>
                      <p>
                        <b>The customer and the vendor are both notified straight away.</b> Nothing else changes: no money
                        moves, no booking state changes, and nobody is assigned to it.
                      </p>
                      <p className="small muted">Deciding it happens on the Disputes queue, where it joins the open cases.</p>
                    </>
                  }
                  onConfirm={() => api.post<DisputeCase>(openDisputePath(bookingId), toOpenBody(form, rupeesToPaise))}
                  successMessage={(result) => {
                    const d = result as DisputeCase;
                    return `Dispute opened: “${d.subject}”. Both sides have been told.`;
                  }}
                  onClose={() => setConfirming(false)}
                  onDone={() => {
                    setForm(EMPTY_OPEN);
                    state.reload();
                  }}
                />
              ) : null}

              {/* **There is no route for one case.** The case file is a panel on /disputes opened
                  from the queue by local state, not a page of its own, and the queue reads no
                  booking filter from the URL. So this links to the queue plainly — a deep link to
                  the new case, or a `?bookingId=` the page would ignore, would both be fiction. */}
              {queue ? (
                <p className="small muted">
                  Open cases are worked through on the <Link href="/disputes">Disputes queue</Link>; it has no per-booking
                  filter, so find it by subject there.
                </p>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

function CaseLine({ d }: { d: DisputeCase }) {
  return (
    <li className="small">
      <StatusPill map={DISPUTE_STATUS} status={d.status} />{' '}
      <b>{d.subject}</b> · {DISPUTE_KIND_LABELS[d.kind]} · raised by {RAISED_BY[d.raisedByRole]}
      {d.amountPaise ? ` · ${rupees(d.amountPaise)}` : ''} · {formatDateTime(d.createdAt)}
    </li>
  );
}
