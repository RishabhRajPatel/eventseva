'use client';
import Link from 'next/link';
import { useState } from 'react';
import { formatDateTime, rupees } from '@eventseva/app-shared';
import { ActionDialog } from '@/components/dialogs';
import { useShell } from '@/components/ShellContext';
import {
  ClearFilters, EmptyState, Fact, PageHead, Pager, QueryView, RefreshingHint, StatusPill, TableHead, TableSkeleton, type Col,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import {
  BAND, CASE_STATUS, CASE_STATUSES, DURATION, evidenceLines, isLive, MOVE_COPY, MOVES_FOR, SUBJECT_LABELS,
  type CaseStatus, type RiskCaseFile, type RiskCasePage, type RiskRules, type RiskSignalPage,
} from '@/lib/risk';
import { can, canView } from '@/lib/roles';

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
  const tab = (['cases', 'signals', 'rules'] as const).find((x) => x === params.get('tab')) ?? 'cases';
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
        {(['cases', 'signals', 'rules'] as const).map((t) => (
          <Link key={t} href={hrefWith({ tab: t === 'cases' ? null : t, page: null })} className="tab" data-current={tab === t ? 'true' : undefined}>
            {t === 'cases' ? 'Cases' : t === 'signals' ? 'What fired' : 'How scoring works'}
          </Link>
        ))}
      </nav>

      {tab === 'cases' ? <Cases onOpen={setOpen} /> : tab === 'signals' ? <Signals /> : <Rules canScan={can(role, 'risk.scan')} />}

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

/** Every signal, whether or not it was ever enough to open a case. */
function Signals() {
  const { params, set, hrefWith } = useUrlState();
  const kind = (['user', 'vendor'] as const).find((k) => k === params.get('kind')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<RiskSignalPage>('/v1/admin/risk/signals', { kind, page });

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
        <ClearFilters show={!!kind} onClear={() => set({ kind: null, page: null })} />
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

            {investigate && isLive(c) ? (
              <div className="btn-row">
                {MOVES_FOR[c.status].map((m) => (
                  <button key={m} type="button" className={m === 'action-taken' ? 'btn btn-danger-outline' : 'btn'} onClick={() => setMove(m)}>
                    {MOVE_COPY[m].label}
                  </button>
                ))}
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
