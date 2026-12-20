'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog, FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { useShell } from '@/components/ShellContext';
import { EmptyState, Pager, QueryView, StatusPill, TableHead, TableSkeleton, type Col } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import {
  canAddEvidence, DECISION_LABELS, DISPUTE_DECISIONS, DISPUTE_ERRORS, DISPUTE_KIND_LABELS, DISPUTE_KINDS, DISPUTE_STATUS,
  DISPUTE_STATUSES, disputeEvidencePath, eventLabel, EVIDENCE_NOTE_MAX, evidenceError, isLive, MOVE_COPY, moveNeedsNote,
  movesFor, RAISED_BY, toEvidenceBody,
  type DisputeCase, type DisputeCasePage, type DisputeDecision, type DisputeMove, type DisputeStatus,
} from '@/lib/dispute-cases';
import { disputeAssignPath } from '@/lib/case-ownership';
import { shortId } from '@/lib/labels';
import { canView } from '@/lib/roles';
import { TakeCase } from '@/components/TakeCase';

const COLS: Col[] = [
  { label: 'Booking' },
  { label: 'About' },
  { label: 'Raised by' },
  { label: 'Amount', num: true },
  { label: 'Status' },
  { label: 'Raised' },
  { label: '' },
];

/**
 * The case files: one per argument, with its own history and its own decision.
 *
 * Deciding here **records** an outcome; it does not move money. A refund goes out through the
 * refund-request queue, a charge is waived on the booking, a damage report is decided on its own
 * page — each with its own authorization and its own cap. Keeping those separate is what stops a
 * decision and a payment from ever disagreeing about how much.
 */
export function DisputeCases() {
  const { session } = useShell();
  const { params, set, hrefWith } = useUrlState();
  const status = DISPUTE_STATUSES.find((s) => s === params.get('case')) ?? '';
  const kind = DISPUTE_KINDS.find((k) => k === params.get('kind')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<DisputeCasePage>('/v1/admin/dispute-cases', { status, kind, page, live: status ? undefined : true });

  const [open, setOpen] = useState<string | null>(null);
  const bookingLinks = canView(session.admin.role, 'bookings');

  return (
    <section className="stack" aria-labelledby="cases-title">
      <h2 id="cases-title">Dispute cases</h2>
      <p className="small muted">
        Deciding a case records the outcome and tells both sides. It does not move money — raise a refund request for that.
      </p>

      <div className="box filters">
        <div className="field">
          <label htmlFor="case-status">Status</label>
          <select
            id="case-status"
            className="select"
            value={status}
            data-active={status ? 'true' : undefined}
            onChange={(e) => set({ case: e.target.value || null, page: null })}
          >
            <option value="">Still open</option>
            {DISPUTE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {DISPUTE_STATUS[s as DisputeStatus].label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="case-kind">About</label>
          <select
            id="case-kind"
            className="select"
            value={kind}
            data-active={kind ? 'true' : undefined}
            onChange={(e) => set({ kind: e.target.value || null, page: null })}
          >
            <option value="">Anything</option>
            {DISPUTE_KINDS.map((k) => (
              <option key={k} value={k}>
                {DISPUTE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} label="Loading disputes…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="No dispute cases">Arguments raised from either app, or opened by the team, show up here.</EmptyState>}
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={COLS} />
                <tbody>
                  {data.items.map((d) => (
                    <tr key={d.id}>
                      <td className="nowrap">
                        {bookingLinks ? (
                          <Link href={`/bookings/${d.bookingId}`} className="mono">
                            EV-{shortId(d.bookingId)}
                          </Link>
                        ) : (
                          <span className="mono">EV-{shortId(d.bookingId)}</span>
                        )}
                        <span className="cell-sub">{d.vendorName ?? '—'}</span>
                      </td>
                      <td>
                        <span className="cell-main">{d.subject}</span>
                        <span className="cell-sub">{DISPUTE_KIND_LABELS[d.kind]}</span>
                      </td>
                      <td>{RAISED_BY[d.raisedByRole]}</td>
                      <td className="num">{d.amountPaise === null ? '—' : rupees(d.amountPaise)}</td>
                      <td>
                        <StatusPill map={DISPUTE_STATUS} status={d.status} />
                        {d.decision ? <span className="cell-sub">{DECISION_LABELS[d.decision]}</span> : null}
                      </td>
                      <td className="nowrap">{formatDateTime(d.createdAt, 'en')}</td>
                      <td>
                        <button type="button" className="btn" onClick={() => setOpen(d.id)}>
                          Open case
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} hasMore={data.hasMore} count={data.items.length} pageSize={25} hrefFor={(p) => hrefWith({ page: p })} />
          </>
        )}
      </QueryView>

      {open ? <CaseFile id={open} onClose={() => setOpen(null)} onChanged={() => state.reload()} /> : null}
    </section>
  );
}

/** One case: the booking it is about, both sides' evidence, the whole history, and the decision. */
function CaseFile({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const state = useApiQuery<DisputeCase>(`/v1/admin/dispute-cases/${id}`);
  const [move, setMove] = useState<DisputeMove | null>(null);
  const [noting, setNoting] = useState(false);
  const [asking, setAsking] = useState(false);
  /** ADM-30c: the written-evidence dialog and its text. */
  const [adding, setAdding] = useState(false);
  const [evidence, setEvidence] = useState('');
  const [decision, setDecision] = useState<DisputeDecision>('customer');
  const [internal, setInternal] = useState(true);
  const [note, setNote] = useState('');
  const [askFrom, setAskFrom] = useState<'customer' | 'vendor'>('vendor');

  const d = state.data;
  const reload = () => {
    state.reload();
    onChanged();
    setMove(null);
    setNoting(false);
    setAsking(false);
    setNote('');
  };

  return (
    <div className="box stack" role="region" aria-label="Dispute case">
      <div className="row-between">
        <h3>{d ? d.subject : 'Loading…'}</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>

      <QueryView state={state} skeleton={<p className="muted">Loading the case…</p>}>
        {(c) => (
          <div className="stack">
            <p>{c.details}</p>
            <p className="small muted">
              {RAISED_BY[c.raisedByRole]} · {DISPUTE_KIND_LABELS[c.kind]} · {c.eventTitle ?? '—'}
              {c.day ? ` · ${c.day}` : ''} · booking {rupees(c.bookingAmountPaise ?? 0)}
              {c.amountPaise === null ? '' : ` · disputed ${rupees(c.amountPaise)}`}
            </p>

            <h4>Evidence</h4>
            {(c.evidence ?? []).length === 0 ? (
              <p className="muted">Nothing attached yet. Ask whichever side should have it.</p>
            ) : (
              <ul className="list">
                {(c.evidence ?? []).map((e) => (
                  <li key={e.id}>
                    <b>{RAISED_BY[e.role]}</b> · {formatDateTime(e.createdAt, 'en')}
                    {e.note ? <div>{e.note}</div> : null}
                    {e.photoId ? <div className="small muted mono">{e.photoId}</div> : null}
                  </li>
                ))}
              </ul>
            )}

            <h4>History</h4>
            <ul className="list">
              {(c.events ?? []).map((e) => (
                <li key={e.id} data-internal={e.internal ? 'true' : undefined}>
                  <b>{eventLabel(e)}</b> · {RAISED_BY[e.actorRole as 'customer'] ?? e.actorRole} · {formatDateTime(e.createdAt, 'en')}
                  {e.internal ? <span className="pill tone-neutral">Internal</span> : null}
                  {e.note ? <div>{e.note}</div> : null}
                </li>
              ))}
            </ul>

            <div className="btn-row">
              {movesFor(c.status).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={m === 'resolve' ? 'btn btn-primary' : m === 'reject' || m === 'escalate' ? 'btn btn-danger-outline' : 'btn'}
                  onClick={() => setMove(m)}
                >
                  {MOVE_COPY[m].button}
                </button>
              ))}
              <button type="button" className="btn" onClick={() => setNoting(true)}>
                Add a note
              </button>
              {/* ADM-30b. Only while it is live: the server would assign a decided dispute too
                  (`lock()` checks existence only), but there is nothing left to work on — the
                  same judgement `movesFor` already makes about the other actions. */}
              {isLive(c.status) ? (
                <TakeCase
                  path={disputeAssignPath(c.id)}
                  assignedTo={c.assignedTo}
                  assignedToEmail={c.assignedToEmail}
                  what="dispute"
                  onDone={() => {
                    state.reload();
                    onChanged();
                  }}
                />
              ) : null}
              {/* ADM-30c. Beside "Ask for evidence": the team putting something on the record
                  itself, rather than requesting it from a party. */}
              {canAddEvidence(c.status) ? (
                <button type="button" className="btn" onClick={() => { setEvidence(''); setAdding(true); }}>
                  Add written evidence
                </button>
              ) : null}
              {isLive(c.status) ? (
                <button type="button" className="btn" onClick={() => setAsking(true)}>
                  Ask for evidence
                </button>
              ) : null}
            </div>

            {move === 'resolve' ? (
              <FormDialog
                title={MOVE_COPY.resolve.title}
                confirmLabel={MOVE_COPY.resolve.confirm}
                busyLabel={MOVE_COPY.resolve.busy}
                valid={note.trim().length >= 3}
                successMessage={MOVE_COPY.resolve.done}
                describeError={(e) => (e instanceof ApiError ? (DISPUTE_ERRORS[e.code] ?? null) : null)}
                onConfirm={() => api.post(`/v1/admin/dispute-cases/${c.id}/resolve`, { decision, note: note.trim() })}
                onClose={() => setMove(null)}
                onDone={reload}
              >
                {(tried) => (
                  <>
                    <FormField id="decision" label="Which way did it go?">
                      <select value={decision} onChange={(e) => setDecision(e.target.value as DisputeDecision)}>
                        {DISPUTE_DECISIONS.map((x) => (
                          <option key={x} value={x}>
                            {DECISION_LABELS[x]}
                          </option>
                        ))}
                      </select>
                    </FormField>
                    <FormField
                      id="decision-note"
                      label="Why (both sides see this)"
                      error={tried && note.trim().length < 3 ? 'Say why, in a sentence.' : undefined}
                    >
                      <textarea value={note} maxLength={4000} rows={4} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                  </>
                )}
              </FormDialog>
            ) : move ? (
              <ActionDialog
                title={MOVE_COPY[move].title}
                confirmLabel={MOVE_COPY[move].confirm}
                busyLabel={MOVE_COPY[move].busy}
                tone={move === 'reject' || move === 'escalate' ? 'danger' : 'primary'}
                input={moveNeedsNote(move) ? { label: 'Why', limits: { min: 3, max: 4000 }, multiline: true } : undefined}
                onConfirm={(text) => api.post(`/v1/admin/dispute-cases/${c.id}/${move}`, moveNeedsNote(move) ? { note: text.trim() } : {})}
                successMessage={MOVE_COPY[move].done}
                onClose={() => setMove(null)}
                onDone={reload}
              />
            ) : null}

            {/* ADM-30c. Its own dialog, not the note one: evidence goes to `dispute_evidence`,
                which `get()` returns to the customer and the vendor with no filter, while an
                internal note is filtered out for them. Different table, different audience. */}
            {adding ? (
              <FormDialog
                title="Add written evidence"
                confirmLabel="Add to the record"
                busyLabel="Adding…"
                valid={evidenceError(evidence) === null}
                describeError={(e) => (isApiError(e) ? (DISPUTE_ERRORS[e.code] ?? null) : null)}
                successMessage="Added to the evidence on this dispute."
                onConfirm={() => api.post(disputeEvidencePath(c.id), toEvidenceBody(evidence))}
                onClose={() => setAdding(false)}
                onDone={reload}
              >
                {(tried) => (
                  <>
                    <p className="small">
                      <b>Both the customer and the vendor can read this.</b> Evidence is part of the dispute record, not a
                      note to the team — use &ldquo;Add a note&rdquo; and keep it internal for anything they should not see.
                    </p>
                    <FormField
                      id="evidence-note"
                      label="What the evidence is"
                      error={tried ? (evidenceError(evidence) ?? undefined) : undefined}
                      hint={`${evidence.trim().length}/${EVIDENCE_NOTE_MAX} · Nobody is notified; it appears on the case for both sides.`}
                    >
                      <textarea
                        className="input"
                        rows={4}
                        maxLength={EVIDENCE_NOTE_MAX}
                        value={evidence}
                        placeholder="What was produced, who gave it, and when"
                        onChange={(e) => setEvidence(e.target.value)}
                      />
                    </FormField>
                    {/* No photo control: an admin has no signer that can upload one. */}
                    <p className="small muted">
                      Text only. Photographs can be added by the customer or the vendor from their own apps.
                    </p>
                  </>
                )}
              </FormDialog>
            ) : null}

            {noting ? (
              <FormDialog
                title="Add a note"
                confirmLabel="Add note"
                busyLabel="Adding…"
                valid={note.trim().length >= 1}
                successMessage="Note added."
                onConfirm={() => api.post(`/v1/admin/dispute-cases/${c.id}/note`, { note: note.trim(), internal })}
                onClose={() => setNoting(false)}
                onDone={reload}
              >
                {() => (
                  <>
                    <FormField id="note-text" label="Note">
                      <textarea value={note} maxLength={4000} rows={4} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                    <FormField
                      id="note-internal"
                      label="Keep this internal"
                      hint="Internal notes are never shown to the customer or the vendor."
                    >
                      <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                    </FormField>
                  </>
                )}
              </FormDialog>
            ) : null}

            {asking ? (
              <FormDialog
                title="Ask for more evidence"
                confirmLabel="Send the request"
                busyLabel="Sending…"
                valid={note.trim().length >= 3}
                successMessage="Asked. They are notified in their app."
                onConfirm={() => api.post(`/v1/admin/dispute-cases/${c.id}/request-evidence`, { from: askFrom, note: note.trim() })}
                onClose={() => setAsking(false)}
                onDone={reload}
              >
                {(tried) => (
                  <>
                    <FormField id="ask-from" label="Who should send it?">
                      <select value={askFrom} onChange={(e) => setAskFrom(e.target.value as 'customer' | 'vendor')}>
                        <option value="vendor">The vendor</option>
                        <option value="customer">The customer</option>
                      </select>
                    </FormField>
                    <FormField
                      id="ask-note"
                      label="What do you need?"
                      error={tried && note.trim().length < 3 ? 'Say what you need.' : undefined}
                    >
                      <textarea value={note} maxLength={4000} rows={3} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                  </>
                )}
              </FormDialog>
            ) : null}
          </div>
        )}
      </QueryView>
    </div>
  );
}
