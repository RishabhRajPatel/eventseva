'use client';
import Link from 'next/link';
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog, FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import { useShell } from '@/components/ShellContext';
import {
  ClearFilters, EmptyState, Fact, PageHead, Pager, QueryView, RefreshingHint, StatusPill, TableHead, TableSkeleton, type Col,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import {
  BAND, CASE_STATUS, CASE_STATUSES, DURATION, evidenceLines, isLive, minScoreError,
  MOVE_COPY, MOVES_FOR, RISK_NOTE, riskNoteError, riskNotePath, ruleLabel, SUBJECT_LABELS, subjectHref, subjectRows,
  SUBJECTS_PAGE_SIZE, SUBJECTS_PATH, subjectsQuery, toRiskNoteBody,
  type CaseStatus, type RiskCaseFile, type RiskCasePage, type RiskRules, type RiskSignalPage, type RiskSubjectPage,
} from '@/lib/risk';
import { riskAssignPath } from '@/lib/case-ownership';
import { can, canView, type AdminRole } from '@/lib/roles';
import { TakeCase } from '@/components/TakeCase';

const CASE_COLS: Col[] = [
  { label: 'Who' },
  { label: 'Score', num: true },
  { label: 'Signals', num: true },
  { label: 'Status' },
  { label: 'Assigned' },
  { label: 'Opened' },
  { label: '' },
];

const SIGNAL_COLS: Col[] = [
  { label: 'Who' },
  { label: 'What fired' },
  { label: 'Points', num: true },
  { label: 'Counted' },
  { label: 'Seen' },
];

/**
 * Behaviour worth a look.
 *
 * Everything on this page is phrased as an observation, because that is all it is. The detector
 * counts things over a window and adds up points; above a documented threshold it asks a person to
 * read the file. **It never blocks a customer, suspends a vendor, holds a payout or cancels a
 * booking** — those all live on their own pages, with their own permissions and their own 2FA
 * checks, and closing a case as "acted on" here records a decision rather than carrying one out.
 *
 * That separation is the whole design. A rule that is right most of the time and acts on its own
 * is a rule that ruins somebody's wedding every so often, and the person it happens to will never
 * know why.
 */
export function RiskView() {
  const { session } = useShell();
  const role = session.admin.role;
  const { params, hrefWith } = useUrlState();
  const tab = (['cases', 'subjects', 'signals', 'rules'] as const).find((x) => x === params.get('tab')) ?? 'cases';
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="page">
      <PageHead
        title="Risk"
        subtitle="Patterns worth a second look, with the rule that spotted each one. A score is a reason to read, never a finding."
      />

      <div className="note">
        <span>
          <b>Nothing here blocks anybody.</b> Closing a case records what somebody decided. Blocking a customer or suspending a vendor happens on
          their own page, with its own permission and its own 2FA check — so a mistake in a threshold can never close an account by itself.
        </span>
      </div>

      <nav className="tabs" aria-label="Risk views">
        {(['cases', 'subjects', 'signals', 'rules'] as const).map((t) => (
          <Link
            key={t}
            href={hrefWith({ tab: t === 'cases' ? null : t, page: null, kind: null, subjectId: null, minScore: null, status: null })}
            className="tab"
            data-current={tab === t ? 'true' : undefined}
          >
            {t === 'cases' ? 'Cases' : t === 'subjects' ? 'Who keeps coming up' : t === 'signals' ? 'What fired' : 'How scoring works'}
          </Link>
        ))}
      </nav>

      {tab === 'cases' ? (
        <Cases onOpen={setOpen} />
      ) : tab === 'subjects' ? (
        <Subjects role={role} onOpen={setOpen} />
      ) : tab === 'signals' ? (
        <Signals />
      ) : (
        <Rules canScan={can(role, 'risk.scan')} />
      )}

      {open ? <CaseFile id={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function Cases({ onOpen }: { onOpen: (id: string) => void }) {
  const { params, set, hrefWith } = useUrlState();
  const status = CASE_STATUSES.find((s) => s === params.get('status')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<RiskCasePage>('/v1/admin/risk/cases', { status, page, live: status ? undefined : true });

  return (
    <>
      <div className="box filters">
        <div className="field">
          <label htmlFor="risk-status">Status</label>
          <select
            id="risk-status"
            className="select"
            value={status}
            data-active={status ? 'true' : undefined}
            onChange={(e) => set({ status: e.target.value || null, page: null })}
          >
            <option value="">Still open</option>
            {CASE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CASE_STATUS[s as CaseStatus].label}
              </option>
            ))}
          </select>
        </div>
        <ClearFilters show={!!status} onClear={() => set({ status: null, page: null })} />
        <RefreshingHint show={state.refreshing} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={CASE_COLS} label="Loading cases…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          <EmptyState title="Nothing to look at" icon="✓">
            No account has enough signals to be worth anybody’s time. The detector keeps counting.
          </EmptyState>
        }
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={CASE_COLS} />
                <tbody>
                  {data.items.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <span className="cell-main">{c.subjectName ?? '—'}</span>
                        <span className="cell-sub">{SUBJECT_LABELS[c.subjectKind]}</span>
                      </td>
                      <td className="num">
                        {c.score}
                        <span className="cell-sub">{BAND[c.band].label}</span>
                      </td>
                      <td className="num">{c.signals ?? '—'}</td>
                      <td>
                        <StatusPill map={CASE_STATUS} status={c.status} />
                        {c.resolution ? <span className="cell-sub">{c.resolution}</span> : null}
                      </td>
                      <td>{c.assignedToEmail ?? <span className="hint">Nobody yet</span>}</td>
                      <td className="nowrap">{formatDateTime(c.openedAt, 'en')}</td>
                      <td>
                        <button type="button" className="btn" onClick={() => onOpen(c.id)}>
                          Open file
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
    </>
  );
}

const SUBJECT_COLS: Col[] = [
  { label: 'Who' },
  { label: 'Score', num: true },
  { label: 'Signals', num: true },
  { label: 'What fired' },
  { label: 'Last seen' },
  { label: '' },
];

/**
 * ADM-32 — every subject with live signals, highest score first.
 *
 * This is the list the cases tab is drawn FROM, not a second opinion about it: a case exists only
 * above the threshold, and everyone below it is here and nowhere else. The service is explicit
 * that the low scores belong on screen — "a customer sitting on 25 points has not been accused of
 * anything and nobody is asked to look at them, but somebody investigating a related account
 * should be able to see that they exist".
 *
 * **Every judgement shown is the server's.** The band is read off the row, the review threshold off
 * the page, and the order out of the array. Nothing is recomputed, ranked or classified here.
 */
function Subjects({ role, onOpen }: { role: AdminRole; onOpen: (id: string) => void }) {
  const { params, set, hrefWith } = useUrlState();
  const kind = (['user', 'vendor'] as const).find((k) => k === params.get('kind')) ?? '';
  const minScore = params.get('minScore') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const scoreProblem = minScoreError(minScore);
  const state = useApiQuery<RiskSubjectPage>(SUBJECTS_PATH, subjectsQuery({ kind, minScore, page }));
  // The labels are the catalogue's own; the list renders perfectly well before this arrives.
  const rules = useApiQuery<RiskRules>('/v1/admin/risk/rules');
  const vendorLinks = canView(role, 'vendors');
  const filtered = Boolean(kind || minScore);

  return (
    <>
      <p className="small muted">
        Everyone the rules have noticed in the last thirty days, including scores too low for anybody to be asked to look. The score, the band and the
        order are the detector’s own.
      </p>

      <div className="box filters">
        <div className="field">
          <label htmlFor="subj-kind">About</label>
          <select id="subj-kind" className="select" value={kind} data-active={kind ? 'true' : undefined} onChange={(e) => set({ kind: e.target.value || null, page: null })}>
            <option value="">Anyone</option>
            <option value="user">Customers</option>
            <option value="vendor">Vendors</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="subj-min">At least</label>
          <input
            id="subj-min"
            className="input"
            inputMode="numeric"
            value={minScore}
            placeholder="points"
            aria-invalid={scoreProblem ? 'true' : undefined}
            aria-describedby={scoreProblem ? 'subj-min-error' : undefined}
            data-active={minScore && !scoreProblem ? 'true' : undefined}
            onChange={(e) => set({ minScore: e.target.value || null, page: null }, { replace: true })}
          />
          {scoreProblem ? (
            <span id="subj-min-error" className="field-error" role="alert">
              {scoreProblem}
            </span>
          ) : null}
        </div>
        <ClearFilters show={filtered} onClear={() => set({ kind: null, minScore: null, page: null })} />
        <RefreshingHint show={state.refreshing} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={SUBJECT_COLS} label="Loading the list…" />}
        isEmpty={(d) => subjectRows(d).length === 0}
        empty={
          <EmptyState title="Nobody is showing up" icon="✓">
            {filtered ? 'Nothing matches these filters.' : 'No rule has matched anybody in the last thirty days.'}
          </EmptyState>
        }
      >
        {(data) => {
          // Normalised once: the table and the pager were each re-running the same filter+map.
          const rows = subjectRows(data);
          return (
          <>
            {/* The threshold is the server's number, printed, never used to decide anything here. */}
            <p className="small muted">
              A person is asked to look at <b>{data.reviewAt} points or more</b>. Below that a subject is listed and nothing else happens.
            </p>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={SUBJECT_COLS} />
                <tbody>
                  {rows.map((s) => {
                    const href = subjectHref(s, { vendors: vendorLinks });
                    return (
                      <tr key={`${s.subjectKind}:${s.subjectId}`}>
                        <td>
                          {href ? (
                            <Link href={href} className="cell-main">
                              {s.subjectName ?? '—'}
                            </Link>
                          ) : (
                            <span className="cell-main">{s.subjectName ?? '—'}</span>
                          )}
                          <span className="cell-sub">{SUBJECT_LABELS[s.subjectKind]}</span>
                        </td>
                        <td className="num">
                          {s.score}
                          {/* The band the server put on the row — not one derived from the number beside it. */}
                          <span className="cell-sub">{BAND[s.band].label}</span>
                        </td>
                        <td className="num">{s.signals}</td>
                        <td>
                          {s.rules.length === 0 ? (
                            <span className="hint">—</span>
                          ) : (
                            <ul className="bare small">
                              {s.rules.map((r) => (
                                <li key={r}>{ruleLabel(r, rules.data?.rules)}</li>
                              ))}
                            </ul>
                          )}
                        </td>
                        <td className="nowrap">{s.lastSignalAt ? formatDateTime(s.lastSignalAt, 'en') : '—'}</td>
                        <td>
                          {/* Both drilldowns exist on the API already: the case file by id, and the
                              signals list filtered to one subject. Nothing new was asked of it. */}
                          {s.caseId ? (
                            <button type="button" className="btn" onClick={() => onOpen(s.caseId as string)}>
                              Open file
                            </button>
                          ) : null}
                          <Link className="btn btn-outline-royal btn-small" href={hrefWith({ tab: 'signals', kind: s.subjectKind, subjectId: s.subjectId, minScore: null, page: null })}>
                            What fired
                          </Link>
                          {s.caseStatus ? <StatusPill map={CASE_STATUS} status={s.caseStatus} /> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} hasMore={data.hasMore} count={rows.length} pageSize={SUBJECTS_PAGE_SIZE} hrefFor={(p) => hrefWith({ page: p })} />
          </>
          );
        }}
      </QueryView>
    </>
  );
}

/** Every signal, whether or not it was ever enough to open a case. */
function Signals() {
  const { params, set, hrefWith } = useUrlState();
  const kind = (['user', 'vendor'] as const).find((k) => k === params.get('kind')) ?? '';
  // ADM-32: the subjects list drills in here. `SignalsQuery.subjectId` has always accepted a uuid
  // (risk.controller.ts:28); only the screen never passed one.
  const subjectId = params.get('subjectId') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<RiskSignalPage>('/v1/admin/risk/signals', { kind, subjectId, page });

  return (
    <>
      <p className="small muted">
        Everything the rules have noticed, including scores too low for anybody to be asked to look. A pattern that was not worth a case on its own
        is still worth seeing while reading a related one.
      </p>
      <div className="box filters">
        <div className="field">
          <label htmlFor="risk-kind">About</label>
          <select id="risk-kind" className="select" value={kind} data-active={kind ? 'true' : undefined} onChange={(e) => set({ kind: e.target.value || null, page: null })}>
            <option value="">Anyone</option>
            <option value="user">Customers</option>
            <option value="vendor">Vendors</option>
          </select>
        </div>
        {/* ADM-32: when the subjects list sent the reader here, say so — a filter nobody can see
            is a filter that reads as an empty log. */}
        {subjectId ? <span className="chip">One subject only</span> : null}
        <ClearFilters show={!!(kind || subjectId)} onClear={() => set({ kind: null, subjectId: null, page: null })} />
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={SIGNAL_COLS} label="Loading signals…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="Nothing has fired" icon="✓">No rule has matched anybody in the last thirty days.</EmptyState>}
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={SIGNAL_COLS} />
                <tbody>
                  {data.items.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <span className="cell-main">{s.subjectName ?? '—'}</span>
                        <span className="cell-sub">{SUBJECT_LABELS[s.subjectKind]}</span>
                      </td>
                      <td>
                        <span className="cell-main">{s.label}</span>
                        <span className="cell-sub">{BAND[s.severity].label}</span>
                      </td>
                      <td className="num">{s.score}</td>
                      <td>
                        <ul className="bare small">
                          {evidenceLines(s.evidence, rupees).map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      </td>
                      <td className="nowrap">{formatDateTime(s.createdAt, 'en')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={data.page} hasMore={data.hasMore} count={data.items.length} pageSize={25} hrefFor={(p) => hrefWith({ page: p })} />
          </>
        )}
      </QueryView>
    </>
  );
}

/**
 * The scoring rules, in full.
 *
 * Published rather than hidden on purpose: a reviewer being asked to act on a number deserves to
 * know exactly what produced it, and a rule nobody can inspect is a rule nobody can correct.
 */
function Rules({ canScan }: { canScan: boolean }) {
  const state = useApiQuery<RiskRules>('/v1/admin/risk/rules');
  const [scanning, setScanning] = useState(false);

  return (
    <QueryView state={state} skeleton={<TableSkeleton cols={[{ label: 'Rule' }, { label: 'Fires when' }, { label: 'Points', num: true }]} label="Loading rules…" />}>
      {(r) => (
        <>
          <div className="facts">
            <Fact label="Asked to look at">{r.reviewAt} points or more</Fact>
            <Fact label="Highest possible">{r.scoreCap} points</Fact>
            <Fact label="A signal counts for">{r.lifetimeDays} days</Fact>
          </div>
          <p className="small muted">
            A subject’s score is the sum of its live signals, capped — the cap is what stops one noisy rule firing over and over from manufacturing
            certainty out of repetition. These thresholds are a documented starting point, not a measurement: they have not been tuned against real
            fraud, because there has not been any to tune against.
          </p>

          <div className="table-wrap">
            <table className="tbl">
              <TableHead cols={[{ label: 'Rule' }, { label: 'About' }, { label: 'Fires when' }, { label: 'Looks back' }, { label: 'Points', num: true }]} />
              <tbody>
                {r.rules.map((rule) => (
                  <tr key={rule.rule}>
                    <td>
                      <span className="cell-main">{rule.label}</span>
                      <span className="cell-sub mono">{rule.rule}</span>
                    </td>
                    <td>{SUBJECT_LABELS[rule.subject]}</td>
                    <td>{rule.fires}</td>
                    <td className="nowrap">{DURATION(rule.windowHours)}</td>
                    <td className="num">{rule.score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canScan ? (
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => setScanning(true)}>
                Run the detector now
              </button>
            </div>
          ) : null}

          {scanning ? (
            <ActionDialog
              title="Run the detector now?"
              description="Counts every rule over its window and opens a case for anything above the threshold. It writes signals and cases, and changes nothing else. Running it twice in one hour does nothing the second time."
              confirmLabel="Run it"
              busyLabel="Counting…"
              onConfirm={() => api.post('/v1/admin/risk/scan')}
              successMessage={(result) => {
                const s = result as { signalsNew: number; casesOpened: number };
                return s.casesOpened
                  ? `${s.signalsNew} new signal${s.signalsNew === 1 ? '' : 's'}, ${s.casesOpened} case${s.casesOpened === 1 ? '' : 's'} opened.`
                  : s.signalsNew
                    ? `${s.signalsNew} new signal${s.signalsNew === 1 ? '' : 's'}; nothing crossed the threshold.`
                    : 'Nothing new.';
              }}
              onClose={() => setScanning(false)}
              onDone={() => state.reload()}
            />
          ) : null}
        </>
      )}
    </QueryView>
  );
}

/** One case: who it is about, every signal behind it, and the whole history. */
function CaseFile({ id, onClose }: { id: string; onClose: () => void }) {
  const { session } = useShell();
  const state = useApiQuery<RiskCaseFile>(`/v1/admin/risk/cases/${id}`);
  const [move, setMove] = useState<keyof typeof MOVE_COPY | null>(null);
  /** ADM-32b: the note dialog and its text. */
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const investigate = can(session.admin.role, 'risk.investigate');
  const vendorLinks = canView(session.admin.role, 'vendors');
  const userLinks = canView(session.admin.role, 'users');

  return (
    <div className="box stack" role="region" aria-label="Risk case">
      <div className="row-between">
        <h3>{state.data?.subjectName ?? 'Loading…'}</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>

      <QueryView state={state} skeleton={<p className="muted">Loading the file…</p>}>
        {(c) => (
          <div className="stack">
            <div className="facts">
              <Fact label="Score when opened">
                {c.score} · {BAND[c.band].label}
              </Fact>
              <Fact label="Status">
                <StatusPill map={CASE_STATUS} status={c.status} />
              </Fact>
              <Fact label="Opened">{formatDateTime(c.openedAt, 'en')}</Fact>
              {c.closedAt ? <Fact label="Closed">{`${c.closedByEmail ?? 'Someone'} · ${formatDateTime(c.closedAt, 'en')}`}</Fact> : null}
            </div>

            {c.subject ? (
              <p className="small">
                {SUBJECT_LABELS[c.subjectKind]}:{' '}
                {c.subjectKind === 'vendor' && vendorLinks ? (
                  <Link href={`/vendors/${c.subjectId}`}>{String(c.subject.name ?? '—')}</Link>
                ) : c.subjectKind === 'user' && userLinks ? (
                  <Link href={`/users?q=${c.subjectId}`}>{String(c.subject.name ?? '—')}</Link>
                ) : (
                  String(c.subject.name ?? '—')
                )}{' '}
                · {String(c.subject.city ?? '—')} · {String(c.subject.bookings ?? 0)} bookings
                {c.subject.status ? ` · ${String(c.subject.status)}` : null}
              </p>
            ) : (
              <p className="hint">This account no longer exists.</p>
            )}
            <p className="hint">
              Need to telephone them? Open the record above — their number lives there, where reading it is itself a permission.
            </p>

            <h4>What fired</h4>
            <ul className="bare">
              {c.signals.map((s) => (
                <li key={s.id} className="stack-tight">
                  <b>{s.label}</b> <span className="hint">· {s.score} points · {formatDateTime(s.createdAt, 'en')}</span>
                  {s.fires ? <div className="hint">Fires when: {s.fires}</div> : null}
                  <div className="small">{evidenceLines(s.evidence, rupees).join(' · ')}</div>
                </li>
              ))}
            </ul>

            <h4>History</h4>
            <ol className="bare small">
              {c.events.map((e) => (
                <li key={e.id}>
                  <b>{e.event.replace('_', ' ')}</b> · {e.adminEmail ?? 'the detector'} · {formatDateTime(e.createdAt, 'en')}
                  {e.note ? <div>{e.note}</div> : null}
                </li>
              ))}
            </ol>

            {/* ADM-32b. Outside the `isLive` guard on purpose: `note()` checks only that the case
                exists, with no `closed_at IS NULL` condition, so the server accepts a note on a
                closed case — and recording what was found after one was cleared is the point. */}
            {investigate ? (
              <div className="btn-row">
                <button type="button" className="btn" onClick={() => { setNote(''); setNoting(true); }}>
                  Add a note
                </button>
              </div>
            ) : null}

            {noting ? (
              <FormDialog
                title="Add a note to this case"
                confirmLabel="Add note"
                busyLabel="Adding…"
                valid={riskNoteError(note) === null}
                successMessage="Note added to the case history."
                onConfirm={() => api.post(riskNotePath(c.id), toRiskNoteBody(note))}
                onClose={() => setNoting(false)}
                onDone={() => state.reload()}
              >
                {(tried) => (
                  <>
                    <p className="small">
                      {/* Internal by construction, not by a flag: there is no customer or partner
                          route anywhere that reads a risk case. */}
                      <b>Only the team can see this.</b> A risk case is never shown to the customer or the vendor it is
                      about, so there is no setting to choose here.
                    </p>
                    <FormField
                      id="risk-note"
                      label="Note"
                      error={tried ? (riskNoteError(note) ?? undefined) : undefined}
                      hint={`${note.trim().length}/${RISK_NOTE.max} · Nobody is notified. The score and the status do not change.`}
                    >
                      <textarea
                        className="input"
                        rows={4}
                        maxLength={RISK_NOTE.max}
                        value={note}
                        placeholder="What you checked, and what you found"
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </FormField>
                    {!isLive(c) ? (
                      <p className="small muted">
                        This case is closed. A note can still be added — the record stays open to what was learned
                        afterwards — but nothing about the decision changes.
                      </p>
                    ) : null}
                  </>
                )}
              </FormDialog>
            ) : null}

            {investigate && isLive(c) ? (
              <div className="btn-row">
                {MOVES_FOR[c.status].map((m) => (
                  <button key={m} type="button" className={m === 'action-taken' ? 'btn btn-danger-outline' : 'btn'} onClick={() => setMove(m)}>
                    {MOVE_COPY[m].label}
                  </button>
                ))}
                {/* ADM-30b. Behind `risk.investigate`, which support, finance and super hold —
                    exactly the controller's class guard. The server refuses a closed case itself
                    (`WHERE closed_at IS NULL`), and `isLive` keeps the button off one anyway. */}
                <TakeCase
                  path={riskAssignPath(c.id)}
                  assignedTo={c.assignedTo}
                  assignedToEmail={c.assignedToEmail}
                  what="case"
                  onDone={() => state.reload()}
                />
              </div>
            ) : null}

            {move ? (
              <ActionDialog
                title={MOVE_COPY[move].title}
                description={MOVE_COPY[move].description}
                confirmLabel={MOVE_COPY[move].label}
                tone={move === 'action-taken' ? 'danger' : 'primary'}
                input={
                  MOVE_COPY[move].needsNote
                    ? { label: 'What did you find?', what: 'A note', multiline: true, limits: { min: 3, max: 4000 },
                        hint: 'The next person to see this account reads this. Say what you checked, not just the answer.' }
                    : undefined
                }
                onConfirm={(note) => api.post(`/v1/admin/risk/cases/${c.id}/${move}`, note ? { note } : {})}
                successMessage="Recorded."
                onClose={() => setMove(null)}
                onDone={() => state.reload()}
              />
            ) : null}
          </div>
        )}
      </QueryView>
    </div>
  );
}
