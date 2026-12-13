'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog } from '@/components/dialogs';
import { useShell } from '@/components/ShellContext';
import {
  ClearFilters, EmptyState, PageHead, Pager, QueryView, RefreshingHint, StatusPill, TableHead, TableSkeleton, type Col,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import { shortId } from '@/lib/labels';
import {
  ASKED_BY, isOverdrawn, isPending, refundableFor, REFUND_REQUEST_ERRORS, REFUND_REQUEST_STATUS, REFUND_REQUEST_STATUSES,
  type RefundRequest, type RefundRequestPage, type RefundRequestStatus,
} from '@/lib/refund-requests';
import { can, canView } from '@/lib/roles';

const colsFor = (manage: boolean): Col[] => [
  { label: 'Booking' },
  { label: 'Asked by' },
  { label: 'Amount', num: true },
  { label: 'Still refundable', num: true },
  { label: 'Reason' },
  { label: 'Status' },
  { label: 'Asked' },
  ...(manage ? [{ label: 'Decision' }] : []),
];

/**
 * The queue of people asking for money back.
 *
 * Approving here is the moment money actually leaves, and it goes out through exactly the path the
 * manual refund button has always used — same caps, same audit row, same outbound queue. The API
 * asks for a fresh 2FA code before it will do it, which is why pressing Approve may open the
 * second-factor dialog first.
 *
 * "Still refundable" is shown next to the amount on purpose: a request asked for on Monday can be
 * overtaken by a cancellation refund on Tuesday, and an admin should see that before they approve
 * rather than after the API refuses.
 */
export function RefundRequestsView() {
  const { session } = useShell();
  const role = session.admin.role;
  const { params, set, hrefWith } = useUrlState();
  const status = REFUND_REQUEST_STATUSES.find((s) => s === params.get('status')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<RefundRequestPage>('/v1/admin/refund-requests', { status, page });
  const [deciding, setDeciding] = useState<{ request: RefundRequest; action: 'approve' | 'reject' } | null>(null);

  const manage = can(role, 'booking.refund');
  const bookingLinks = canView(role, 'bookings');
  const bookingRef = (id: string) =>
    bookingLinks ? (
      <Link href={`/bookings/${id}`} className="mono">
        EV-{shortId(id)}
      </Link>
    ) : (
      <span className="mono">EV-{shortId(id)}</span>
    );

  return (
    <div className="page">
      <PageHead title="Refund requests" subtitle="Money customers and vendors have asked to have back. Waiting ones come first.">
        <RefreshingHint show={state.refreshing} />
      </PageHead>

      <div className="note">
        <span>
          <b>Approving sends the money.</b> It goes out through the same path as a manual refund — capped at what was actually captured less what
          has already gone back — and asks for a fresh 2FA code first. Rejecting closes the request and tells the customer why.
        </span>
      </div>

      <div className="box filters">
        <div className="field">
          <label htmlFor="rr-status">Status</label>
          <select
            id="rr-status"
            className="select"
            value={status}
            data-active={status ? 'true' : undefined}
            onChange={(e) => set({ status: e.target.value || null, page: null })}
          >
            <option value="">All statuses</option>
            {REFUND_REQUEST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {REFUND_REQUEST_STATUS[s as RefundRequestStatus].label}
              </option>
            ))}
          </select>
        </div>
        <ClearFilters show={!!status} onClear={() => set({ status: null, page: null })} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={colsFor(manage)} label="Loading refund requests…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="No refund requests">Requests raised from either app, or by the team, show up here.</EmptyState>}
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={colsFor(manage)} />
                <tbody>
                  {data.items.map((r) => {
                    const left = refundableFor(r);
                    return (
                      <tr key={r.id}>
                        <td className="nowrap">
                          {bookingRef(r.bookingId)}
                          <span className="cell-sub">{r.vendorName ?? '—'}</span>
                        </td>
                        <td>
                          <span className="cell-main">{ASKED_BY[r.requestedByRole]}</span>
                          {r.fromVendorPayout ? <span className="cell-sub">From the vendor’s payout</span> : null}
                        </td>
                        <td className="num">{rupees(r.amountPaise)}</td>
                        <td className="num">
                          {left === null ? '—' : rupees(left)}
                          {isOverdrawn(r) ? <span className="cell-sub tone-danger">Less than asked for</span> : null}
                        </td>
                        <td>{r.reason}</td>
                        <td>
                          <StatusPill map={REFUND_REQUEST_STATUS} status={r.status} />
                          {r.lastError ? <span className="cell-sub">{r.lastError}</span> : null}
                          {r.decisionNote ? <span className="cell-sub">{r.decisionNote}</span> : null}
                        </td>
                        <td className="nowrap">{formatDateTime(r.createdAt, 'en')}</td>
                        {manage ? (
                          <td>
                            {isPending(r) ? (
                              <div className="btn-row">
                                <button type="button" className="btn btn-primary" onClick={() => setDeciding({ request: r, action: 'approve' })}>
                                  Approve
                                </button>
                                <button type="button" className="btn btn-danger-outline" onClick={() => setDeciding({ request: r, action: 'reject' })}>
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="hint">
                                {r.decidedAt ? `${r.decidedByEmail ?? 'Decided'} · ${formatDateTime(r.decidedAt, 'en')}` : '—'}
                              </span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} hasMore={data.hasMore} count={data.items.length} pageSize={25} hrefFor={(p) => hrefWith({ page: p })} />
          </>
        )}
      </QueryView>

      {deciding ? (
        <ActionDialog
          title={
            deciding.action === 'approve'
              ? `Refund ${rupees(deciding.request.amountPaise)} to the customer?`
              : `Reject this request for ${rupees(deciding.request.amountPaise)}?`
          }
          description={
            deciding.action === 'approve' ? (
              <p>
                The money goes back to the customer through the payment provider.
                {deciding.request.fromVendorPayout ? ' It is taken off the vendor’s payout for this booking.' : ''}
                {isOverdrawn(deciding.request)
                  ? ' More has already been refunded since this was asked for, so the API will refuse it — reject this and raise a new one.'
                  : ''}
              </p>
            ) : (
              <p>The customer is told, with the reason you give. The request is closed and a new one can be raised.</p>
            )
          }
          confirmLabel={deciding.action === 'approve' ? 'Send the refund' : 'Reject request'}
          busyLabel={deciding.action === 'approve' ? 'Refunding…' : 'Rejecting…'}
          tone={deciding.action === 'approve' ? 'primary' : 'danger'}
          input={
            deciding.action === 'reject'
              ? { label: 'Why (shown to the customer)', limits: { min: 3, max: 500 }, multiline: true }
              : { label: 'Note (for the record, optional)', limits: { min: 0, max: 500 }, multiline: true }
          }
          onConfirm={(note) =>
            api.post(`/v1/admin/refund-requests/${deciding.request.id}/${deciding.action}`, note.trim() ? { note: note.trim() } : {})
          }
          successMessage={deciding.action === 'approve' ? 'Refund sent.' : 'Request rejected.'}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            state.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** Turns the API's refusals into something an admin can act on. Used by the dialog's error line. */
export const describeRefundRequestError = (error: unknown) =>
  error instanceof ApiError ? (REFUND_REQUEST_ERRORS[error.code] ?? null) : null;
