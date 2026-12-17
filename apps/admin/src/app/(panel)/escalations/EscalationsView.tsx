'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog, FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { MediaThumb } from '@/components/MediaThumb';
import { useShell } from '@/components/ShellContext';
import { ClearFilters, EmptyState, Fact, Pager, QueryView, RefreshingHint, PageHead, StatusPill, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import {
  BY_ROLE, canTakeUp, CONDITION_LABELS, countedFor, ESCALATION_ERRORS, EVENT_LABELS, EVIDENCE_ROLE, isDecidable, isLive,
  REPAIR_LABELS, REPORT_STATUS, REPORT_STATUSES, RESPONSIBLE_EFFECT, RESPONSIBLE_LABELS, RESPONSIBLE_PARTIES,
  type DamageReportDetail, type ReportPage, type ReportStatus, type ResponsibleParty,
} from '@/lib/escalations';
import { shortId } from '@/lib/labels';
import { canView } from '@/lib/roles';

const PAGE_SIZE = 25;

const COLS: Col[] = [
  { label: 'Booking' },
  { label: 'Item' },
  { label: 'What happened' },
  { label: 'Asking for', num: true },
  { label: 'Status' },
  { label: 'Escalated' },
  { label: '' },
];

/**
 * Phase E's escalation queue — the damage and missing-item reports a vendor and a customer could
 * not settle between them.
 *
 * Until this page existed an escalated report was reachable by API only, which the phase report
 * called the largest single gap in the product: the routes were there, the tests were there, and
 * nobody could read one. Building the page found that the API was not reachable either — the
 * controller stacked the customer/partner `AuthGuard` in front of `AdminGuard`, so every admin
 * token was refused with a 401 before the role guard ran.
 *
 * Deciding here is the one act that closes a report. It names who is answerable and, through the
 * service rather than this screen, that decision is what waives the charge or leaves it standing —
 * so the button says which before it is pressed.
 */
export function EscalationsView() {
  const { session } = useShell();
  const { params, set, hrefWith } = useUrlState();
  const status = REPORT_STATUSES.find((s) => s === params.get('status')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<ReportPage>('/v1/admin/damage-reports', {
    status: status || undefined,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });
  const [open, setOpen] = useState<string | null>(null);
  const bookingLinks = canView(session.admin.role, 'bookings');

  return (
    <div className="page">
      <PageHead
        title="Damage escalations"
        subtitle="Reports about broken or missing items that the vendor and the customer could not settle between them."
      >
        <RefreshingHint show={state.refreshing} />
      </PageHead>

      <div className="note">
        <span>
          <b>A decision closes the report and settles the charge.</b> Naming the customer leaves the charge standing; naming the vendor, the
          driver, or nobody waives it. Nothing is debited either way — a charge is a request for money, and the customer answers it on the
          booking.
        </span>
      </div>

      <div className="box filters">
        <div className="field">
          <label htmlFor="esc-status">Status</label>
          <select
            id="esc-status"
            className="select"
            value={status}
            data-active={status ? 'true' : undefined}
            onChange={(e) => set({ status: e.target.value || null, page: null })}
          >
            <option value="">Waiting on us</option>
            {REPORT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {REPORT_STATUS[s as ReportStatus].label}
              </option>
            ))}
          </select>
        </div>
        <ClearFilters show={!!status} onClear={() => set({ status: null, page: null })} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} label="Loading escalations…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          <EmptyState title={status ? 'Nothing with that status' : 'Nothing waiting on us'}>
            A report arrives here when the vendor or the customer sends it to EventSeva, having failed to agree about it themselves.
          </EmptyState>
        }
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={COLS} />
                <tbody>
                  {data.items.map((r) => {
                    const counted = countedFor(r);
                    return (
                      <tr key={r.id}>
                        <td className="nowrap">
                          {bookingLinks ? (
                            <Link href={`/bookings/${r.bookingId}`} className="mono">
                              EV-{shortId(r.bookingId)}
                            </Link>
                          ) : (
                            <span className="mono">EV-{shortId(r.bookingId)}</span>
                          )}
                          <span className="cell-sub">{r.vendorName ?? '—'}</span>
                        </td>
                        <td>
                          <span className="cell-main">{r.itemName ?? '—'}</span>
                          <span className="cell-sub">
                            {r.qty} {r.kind === 'missing' ? 'not returned' : 'damaged'}
                            {counted === null ? '' : ` of ${counted} counted`}
                          </span>
                        </td>
                        <td>
                          <span className="cell-main">{r.description}</span>
                          <span className="cell-sub">{r.category.replace(/_/g, ' ')}</span>
                        </td>
                        <td className="num">{r.chargeId ? rupees(r.estimatedCostPaise || r.actualCostPaise) : '—'}</td>
                        <td>
                          <StatusPill map={REPORT_STATUS} status={r.status} />
                          {r.responsibleParty !== 'undetermined' ? <span className="cell-sub">{RESPONSIBLE_LABELS[r.responsibleParty]}</span> : null}
                        </td>
                        <td className="nowrap">{formatDateTime(r.updatedAt, 'en')}</td>
                        <td>
                          <button type="button" className="btn" onClick={() => setOpen(r.id)}>
                            Open report
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager page={page} hasMore={data.hasMore} count={data.items.length} pageSize={PAGE_SIZE} hrefFor={(p) => hrefWith({ page: p })} />
          </>
        )}
      </QueryView>

      {open ? <ReportFile id={open} onClose={() => setOpen(null)} onChanged={() => state.reload()} /> : null}
    </div>
  );
}

/**
 * One report: what left the yard, what came back, both sides' photos, the whole history, and the
 * decision.
 *
 * The photos are the point. Evidence has been recorded and listed since Phase E and never
 * *displayed* anywhere, so deciding who broke a chair meant reading a list of Cloudinary ids. A
 * before-and-after pair is the whole argument in two pictures.
 */
function ReportFile({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const state = useApiQuery<DamageReportDetail>(`/v1/admin/damage-reports/${id}`);
  const [acting, setActing] = useState<'review' | 'comment' | 'decide' | null>(null);
  const [party, setParty] = useState<ResponsibleParty>('customer');
  const [note, setNote] = useState('');

  const done = () => {
    state.reload();
    onChanged();
    setActing(null);
    setNote('');
  };

  return (
    <div className="box stack" role="region" aria-label="Damage report">
      <div className="row-between">
        <h3>{state.data ? `${state.data.itemName ?? 'Item'} — ${state.data.qty} ${state.data.kind === 'missing' ? 'not returned' : 'damaged'}` : 'Loading…'}</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>

      <QueryView state={state} skeleton={<p className="muted">Loading the report…</p>}>
        {(r) => {
          const counted = countedFor(r);
          const before = r.evidence.filter((e) => e.role === 'before');
          const after = r.evidence.filter((e) => e.role !== 'before');
          return (
            <div className="stack">
              <p>{r.description}</p>

              <div className="facts">
                <Fact label="Vendor">{r.vendorName ?? '—'}</Fact>
                <Fact label="Customer">{r.customerName ?? '—'}</Fact>
                <Fact label="Dispatched">{r.dispatchedQty ?? '—'}</Fact>
                <Fact label="Counted on return">{counted === null ? '—' : `${counted} ${r.kind === 'missing' ? 'short' : 'damaged'}`}</Fact>
                <Fact label="Condition at dispatch">{r.dispatchCondition ? (CONDITION_LABELS[r.dispatchCondition] ?? r.dispatchCondition) : 'Not recorded'}</Fact>
                <Fact label="Condition on return">{r.conditionAfter ? (CONDITION_LABELS[r.conditionAfter] ?? r.conditionAfter) : '—'}</Fact>
                <Fact label="Repair">{REPAIR_LABELS[r.repairStatus]}</Fact>
                <Fact label="Charge">{r.chargeId ? 'Raised on the booking' : 'None raised'}</Fact>
              </div>

              {r.dispatchNote ? (
                <p className="small muted">
                  <b>Noted at dispatch:</b> {r.dispatchNote}
                </p>
              ) : null}

              {/* The one thing a report may never do is describe more than the return counted. */}
              {counted !== null && r.qty > counted ? (
                <p className="small tone-danger">This report names more than the return counted. Read it carefully before deciding.</p>
              ) : null}

              <h4>Before it left the yard</h4>
              {before.length === 0 ? (
                <p className="muted">No photo was taken at dispatch. The condition above comes from the dispatch record.</p>
              ) : (
                <EvidenceGrid items={before} />
              )}

              <h4>What came back, and what either side added</h4>
              {after.length === 0 ? <p className="muted">Nothing attached.</p> : <EvidenceGrid items={after} />}

              <h4>History</h4>
              <ul className="list">
                {r.history.map((e) => (
                  <li key={e.id}>
                    <b>{EVENT_LABELS[e.event] ?? e.event}</b> · {BY_ROLE[e.actorRole as 'vendor'] ?? e.actorRole}
                    {e.actorName ? ` (${e.actorName})` : ''} · {formatDateTime(e.createdAt, 'en')}
                    {e.note ? <div>{e.note}</div> : null}
                  </li>
                ))}
              </ul>

              {r.resolution ? (
                <p className="small">
                  <b>Decided:</b> {RESPONSIBLE_LABELS[r.responsibleParty]} — {r.resolution}
                </p>
              ) : null}

              <div className="btn-row">
                {canTakeUp(r.status) ? (
                  <button type="button" className="btn" onClick={() => setActing('review')}>
                    Take it up
                  </button>
                ) : null}
                {isLive(r.status) ? (
                  <>
                    <button type="button" className="btn" onClick={() => setActing('comment')}>
                      Add a comment
                    </button>
                    <button type="button" className="btn btn-primary" onClick={() => setActing('decide')}>
                      Decide it
                    </button>
                  </>
                ) : (
                  <span className="hint">This report is {REPORT_STATUS[r.status].label.toLowerCase()} and takes no more changes.</span>
                )}
              </div>

              {acting === 'review' ? (
                <ActionDialog
                  title="Take this report up?"
                  description={
                    <p>
                      It is marked as being read, and both sides are told somebody has it. Nothing is decided and no money moves — this only
                      stops two people picking up the same report.
                    </p>
                  }
                  confirmLabel="Take it up"
                  busyLabel="Taking it up…"
                  tone="primary"
                  input={{ label: 'Note (for the record, optional)', limits: { min: 0, max: 2000 }, multiline: true }}
                  onConfirm={(n) => api.post(`/v1/admin/damage-reports/${r.id}/review`, n.trim() ? { note: n.trim() } : {})}
                  successMessage="Taken up."
                  onClose={() => setActing(null)}
                  onDone={done}
                />
              ) : null}

              {acting === 'comment' ? (
                <ActionDialog
                  title="Add a comment"
                  description={<p>Both the vendor and the customer can read it. An escalated report is taken up by writing on it.</p>}
                  confirmLabel="Add comment"
                  busyLabel="Adding…"
                  tone="primary"
                  input={{ label: 'Comment', limits: { min: 1, max: 2000 }, multiline: true }}
                  onConfirm={(n) => api.post(`/v1/admin/damage-reports/${r.id}/comment`, { note: n.trim() })}
                  successMessage="Added."
                  onClose={() => setActing(null)}
                  onDone={done}
                />
              ) : null}

              {acting === 'decide' ? (
                <FormDialog
                  title="Decide this report"
                  confirmLabel="Record the decision"
                  busyLabel="Deciding…"
                  valid={isDecidable(party) && note.trim().length >= 3}
                  successMessage="Decided. Both sides have been told."
                  describeError={(e) => (e instanceof ApiError ? (ESCALATION_ERRORS[e.code] ?? null) : null)}
                  onConfirm={() => api.post(`/v1/admin/damage-reports/${r.id}/decide`, { responsibleParty: party, resolution: note.trim() })}
                  onClose={() => setActing(null)}
                  onDone={done}
                >
                  {(tried) => (
                    <>
                      <FormField id="party" label="Who is answerable?">
                        <select value={party} onChange={(e) => setParty(e.target.value as ResponsibleParty)}>
                          {RESPONSIBLE_PARTIES.filter(isDecidable).map((p) => (
                            <option key={p} value={p}>
                              {RESPONSIBLE_LABELS[p]}
                            </option>
                          ))}
                        </select>
                      </FormField>
                      <p className="small muted">{RESPONSIBLE_EFFECT[party]}</p>
                      <FormField
                        id="resolution"
                        label="Why (both sides see this)"
                        error={tried && note.trim().length < 3 ? 'Say why, in a sentence.' : undefined}
                      >
                        <textarea value={note} maxLength={2000} rows={4} onChange={(e) => setNote(e.target.value)} />
                      </FormField>
                    </>
                  )}
                </FormDialog>
              ) : null}
            </div>
          );
        }}
      </QueryView>
    </div>
  );
}

/** Evidence, shown rather than listed. A photo with no file behind it still says who added it. */
function EvidenceGrid({ items }: { items: DamageReportDetail['evidence'] }) {
  return (
    <ul
      style={{
        listStyle: 'none',
        padding: 0,
        margin: 0,
        display: 'grid',
        gap: 'var(--gap, 1rem)',
        gridTemplateColumns: 'repeat(auto-fill, minmax(13rem, 1fr))',
      }}
    >
      {items.map((e) => (
        <li key={e.id} className="stack-sm">
          {e.photoId ? (
            <MediaThumb
              media={{ type: 'photo', publicId: e.photoId, width: 0, height: 0, durationSec: null }}
              alt={`${EVIDENCE_ROLE[e.role]} — added by ${BY_ROLE[e.uploadedRole]}`}
            />
          ) : null}
          <span className="small">
            <b>{BY_ROLE[e.uploadedRole]}</b> · {EVIDENCE_ROLE[e.role]}
          </span>
          <span className="small muted">{formatDateTime(e.createdAt, 'en')}</span>
          {e.note ? <span className="small">{e.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}
