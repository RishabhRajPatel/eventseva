'use client';
// ADM-22b — the refund requests and refunds on ONE booking, and raising one on a caller's behalf.
//
// Two routes that had been written, guarded and left without a caller:
//   GET  /v1/admin/refund-requests/bookings/:bookingId   requests + refunds + what is still refundable
//   POST /v1/admin/refund-requests/bookings/:bookingId   "the team raising one on somebody's behalf"
//
// **NEITHER MOVES MONEY, AND NOTHING HERE CAN.** A request is a record that somebody asked. The
// money leaves at `POST /refund-requests/:id/approve`, which is finance-only, needs a fresh 2FA
// code, and calls the same `adminRefund` the Refund button on this page has always called. This
// component never calls it; deciding stays on the Refund requests queue where it has always been.
//
// THREE THINGS THE CONTRACT DECIDES:
//
//  1. **The three amounts are the server's.** `refundable()` returns captured, refunded and
//     refundable; this screen prints them. It does not add, subtract or cap anything itself — the
//     Refund button beside it derives its own ceiling from the booking payload, and two
//     derivations of one number is how a panel starts contradicting itself.
//  2. **A duplicate POST is a SUCCESS that created nothing.** A seen idempotency key, or the
//     one-live-request index, makes `create()` return the request that already exists. So the ids
//     are captured before the call and the returned one is checked against them; saying "raised"
//     for a request somebody else made an hour ago would be a lie about what just happened.
//  3. **No `disputeId`.** The DTO takes one, but the server requires it to belong to this booking
//     and this screen has no dispute picker. Omitting an optional field is valid; guessing a uuid
//     is a 400.
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { EmptyState, Fact, QueryView, StatusPill, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { api } from '@/lib/api';
import { humanize } from '@/lib/labels';
import {
  ASK_REASON, askErrors, bookingHistory, bookingRefundsPath, EMPTY_ASK, hasLiveRequest,
  REFUND_REQUEST_STATUS, toAskBody, wasExisting, type AskForm, type BookingRefundHistory, type RefundRequest,
} from '@/lib/refund-requests';
import { canView, type AdminRole } from '@/lib/roles';

const REQUEST_COLS: Col[] = [
  { label: 'Asked for', num: true },
  { label: 'Why' },
  { label: 'Asked by' },
  { label: 'Status' },
  { label: 'Decided' },
];

const REFUND_COLS: Col[] = [{ label: 'Amount', num: true }, { label: 'Why' }, { label: 'Status' }, { label: 'Sent' }];

/** A key the server can recognise a retry by. Stable for one submission, new for the next. */
const newKey = () => `adm22b-${globalThis.crypto.randomUUID()}`;

export function BookingRefundRequests({ bookingId, role }: { bookingId: string; role: AdminRole }) {
  const state = useApiQuery<BookingRefundHistory>(bookingRefundsPath(bookingId));
  const [form, setForm] = useState<AskForm>(EMPTY_ASK);
  const [asking, setAsking] = useState<{ key: string } | null>(null);
  const set = (patch: Partial<AskForm>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <section className="box stack" aria-labelledby="booking-refund-requests-title" data-testid="booking-refund-requests">
      <div className="section-head">
        <h2 id="booking-refund-requests-title">Refund requests for this booking</h2>
        <span className="small muted">Asking only — approving is on the Refund requests page</span>
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={REQUEST_COLS} rows={3} label="Loading refund requests…" />}
      >
        {(raw) => {
          const data = bookingHistory(raw);
          const live = hasLiveRequest(data.requests);
          const problems = askErrors(form, data.refundablePaise);
          const ready = Object.keys(problems).length === 0;

          return (
            <>
              {/* The server's own three numbers, printed, not recomputed. */}
              <div className="facts">
                <Fact label="Captured from the customer">{rupees(data.capturedPaise)}</Fact>
                <Fact label="Already refunded">{rupees(data.refundedPaise)}</Fact>
                <Fact label="Can still be refunded">{rupees(data.refundablePaise)}</Fact>
              </div>
              <p className="small muted">
                These three are the API&apos;s own figures for this booking. &ldquo;Already refunded&rdquo; is money that has
                actually gone back; an approved request that has not been processed yet is not in it.
              </p>

              {data.requests.length === 0 ? (
                <EmptyState title="Nobody has asked for a refund">
                  No customer, vendor or admin has raised a request on this booking.
                </EmptyState>
              ) : (
                <div className="table-wrap">
                  <table className="tbl" aria-label="Refund requests on this booking">
                    <TableHead cols={REQUEST_COLS} />
                    <tbody>
                      {data.requests.map((r) => (
                        <RequestRow key={r.id} r={r} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {data.refunds.length ? (
                <>
                  <h3>Refunds already made</h3>
                  <p className="small muted">
                    The same rows as the Refund queue above, which also shows how many times each was tried and what the
                    gateway said.
                  </p>
                  <div className="table-wrap">
                    <table className="tbl" aria-label="Refunds already made on this booking">
                      <TableHead cols={REFUND_COLS} />
                      <tbody>
                        {data.refunds.map((f) => (
                          <tr key={f.id}>
                            <td className="num">{rupees(f.amountPaise)}</td>
                            <td>{humanize(f.reason)}</td>
                            <td>{humanize(f.status)}</td>
                            <td className="nowrap">{f.processedAt ? formatDateTime(f.processedAt) : formatDateTime(f.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}

              {/* Raising one. Support and finance both, matching the route's class guard. */}
              {canView(role, 'refundRequests') ? (
                <>
                  <h3>Raise one on the customer&apos;s behalf</h3>
                  {live ? (
                    <p className="small" role="status">
                      A request on this booking is still open. Only one can be live at a time — settle that one on the
                      Refund requests page before raising another.
                    </p>
                  ) : data.refundablePaise === 0 ? (
                    <p className="small" role="status">
                      {data.capturedPaise === 0
                        ? 'No payment was ever captured for this booking, so there is nothing to ask for.'
                        : 'Everything captured has already been refunded.'}
                    </p>
                  ) : (
                    <>
                      <FormField id="ask-amount" label="Amount in rupees" error={form.amount ? problems.amount : undefined}>
                        <input
                          className="input"
                          inputMode="decimal"
                          value={form.amount}
                          placeholder={`up to ${data.refundablePaise / 100}`}
                          onChange={(e) => set({ amount: e.target.value })}
                        />
                      </FormField>
                      <FormField id="ask-reason" label="Why they are asking" error={form.reason ? problems.reason : undefined}>
                        <textarea
                          className="input"
                          rows={2}
                          maxLength={ASK_REASON.max}
                          value={form.reason}
                          placeholder="What the customer said on the call"
                          onChange={(e) => set({ reason: e.target.value })}
                        />
                      </FormField>
                      <label className="btn-row" style={{ gap: '0.6rem', alignItems: 'baseline' }}>
                        <input
                          type="checkbox"
                          checked={form.fromVendorPayout}
                          onChange={(e) => set({ fromVendorPayout: e.target.checked })}
                        />
                        <span>
                          Take it off the vendor&apos;s payout
                          <span className="cell-sub">
                            Recorded on the request now; it only has an effect when finance approves, and the payout caps
                            are checked then.
                          </span>
                        </span>
                      </label>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={!ready}
                          onClick={() => setAsking({ key: newKey() })}
                        >
                          Raise request
                        </button>
                      </div>
                      {!ready && (form.amount || form.reason) ? (
                        <p className="small muted">Fill both boxes correctly to continue.</p>
                      ) : null}
                    </>
                  )}
                </>
              ) : null}

              {asking ? (
                <ActionDialog
                  title="Raise this refund request?"
                  tone="primary"
                  confirmLabel="Raise request"
                  busyLabel="Raising…"
                  cancelLabel="Go back"
                  description={
                    <>
                      <p>
                        Records that <b>{rupees(toAskBody(form, asking.key).amountPaise)}</b> was asked for on this booking,
                        with your reason and your name against it.
                      </p>
                      <p>
                        <b>No money moves.</b> It joins the Refund requests queue, where finance approves or rejects it —
                        approving needs a fresh 2FA code and is the only step that refunds anything.
                      </p>
                      {form.fromVendorPayout ? (
                        <p>Marked to come off the vendor&apos;s payout, which finance will see when they decide.</p>
                      ) : null}
                    </>
                  }
                  onConfirm={async () => {
                    // Captured BEFORE the call: a duplicate comes back as the request that already
                    // existed, and this is the only way to tell that from one we just made.
                    const known = bookingHistory(state.data).requests.map((r) => r.id);
                    const made = await api.post<RefundRequest>(bookingRefundsPath(bookingId), toAskBody(form, asking.key));
                    return { made, known };
                  }}
                  successMessage={(result) => {
                    const { made, known } = result as { made: RefundRequest; known: string[] };
                    return wasExisting(known, made.id)
                      ? `There was already a request for ${rupees(made.amountPaise)} on this booking. Nothing new was raised.`
                      : `Asked for ${rupees(made.amountPaise)}. Finance decides it on the Refund requests page.`;
                  }}
                  onClose={() => setAsking(null)}
                  onDone={() => {
                    setForm(EMPTY_ASK);
                    state.reload();
                  }}
                />
              ) : null}
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

function RequestRow({ r }: { r: RefundRequest }) {
  return (
    <tr>
      <td className="num">{rupees(r.amountPaise)}</td>
      <td>
        <span className="cell-main">{r.reason}</span>
        {r.fromVendorPayout ? <span className="cell-sub">Off the vendor&apos;s payout</span> : null}
      </td>
      <td>{r.requestedByRole === 'admin' ? 'EventSeva' : r.requestedByRole === 'vendor' ? 'Vendor' : 'Customer'}</td>
      <td>
        <StatusPill map={REFUND_REQUEST_STATUS} status={r.status} />
        {/* `last_error` stores the server's own message, not a code, so it is printed as it came —
            the same way the Refund requests queue shows it. */}
        {r.lastError ? <span className="cell-sub">{r.lastError}</span> : null}
      </td>
      <td className="nowrap">
        {r.decidedAt ? formatDateTime(r.decidedAt) : <span className="hint">Not yet</span>}
        {r.decisionNote ? <span className="cell-sub">{r.decisionNote}</span> : null}
      </td>
    </tr>
  );
}
