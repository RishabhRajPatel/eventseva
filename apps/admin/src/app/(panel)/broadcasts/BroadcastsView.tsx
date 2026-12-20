'use client';
import { useState } from 'react';
import { formatDateTime } from '@eventseva/app-shared';
import { ActionDialog, FormDialog } from '@/components/dialogs';
import { FormField } from '@/components/FormField';
import {
  ClearFilters, EmptyState, Fact, PageHead, Pager, QueryView, RefreshingHint, StatusPill, TableHead, TableSkeleton, type Col,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { useUrlState } from '@/hooks/useUrlState';
import { api } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import {
  AUDIENCE_LABELS, BODY_MAX, BROADCAST_ERRORS, BROADCAST_STATUS, BROADCAST_STATUSES, canEditBroadcast, createSchedule,
  hasDeliveryLog, scheduleError, TITLE_MAX, targetSummary, validate,
  type Audience, type Broadcast, type BroadcastForm, type BroadcastPage, type BroadcastPreview, type BroadcastStatus,
} from '@/lib/broadcasts';
import type { CouponLookup } from '@/lib/coupons';
import { DeliveryLog } from './DeliveryLog';
import { EditBroadcast } from './EditBroadcast';
import { ScheduleAt, ScheduleWarnings } from './ScheduleFields';

const COLS: Col[] = [
  { label: 'Announcement' },
  { label: 'Who it goes to' },
  { label: 'Status' },
  { label: 'Reached', num: true },
  { label: 'Made' },
  { label: '' },
];

const EMPTY: BroadcastForm = { titleEn: '', titleHi: '', bodyEn: '', bodyHi: '', audience: 'customers', cityIds: [], categoryIds: [] };

const describe = (e: unknown) => (isApiError(e) ? BROADCAST_ERRORS[e.code] ?? null : null);

/**
 * Announcements.
 *
 * Every one of these becomes an ordinary notification in the recipient's own language and arrives
 * through the same inbox and the same push as a booking confirmation — so there is nothing new for
 * anyone to learn, on either side.
 *
 * Three things are deliberately in the way of sending one. The preview shows the **real** audience
 * before anything goes out, including who it will miss and why. Sending asks for a fresh 2FA code,
 * because the one button here that cannot be undone should not work from an unattended session.
 * And a campaign rate limit refuses the sixth announcement of the day: the thing being protected is
 * attention, and a product that announces something every hour is one whose announcements nobody
 * reads.
 */
export function BroadcastsView() {
  const { params, set, hrefWith } = useUrlState();
  const status = BROADCAST_STATUSES.find((s) => s === params.get('status')) ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const state = useApiQuery<BroadcastPage>('/v1/admin/broadcasts', { status, page });
  const lookup = useApiQuery<CouponLookup>('/v1/admin/lookup');
  const [composing, setComposing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="page">
      <PageHead title="Announcements" subtitle="One message to every customer or every vendor, in both languages, through the inbox they already use.">
        <RefreshingHint show={state.refreshing} />
      </PageHead>

      <div className="note">
        <span>
          <b>An announcement cannot be taken back.</b> Preview it against the real audience first — the preview also shows how many people have
          switched announcements off, who still get their bookings and payments either way.
        </span>
      </div>

      <div className="box filters">
        <div className="field">
          <label htmlFor="bc-status">Status</label>
          <select id="bc-status" className="select" value={status} data-active={status ? 'true' : undefined} onChange={(e) => set({ status: e.target.value || null, page: null })}>
            <option value="">All</option>
            {BROADCAST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {BROADCAST_STATUS[s as BroadcastStatus].label}
              </option>
            ))}
          </select>
        </div>
        <ClearFilters show={!!status} onClear={() => set({ status: null, page: null })} />
        <button type="button" className="btn btn-primary" onClick={() => setComposing(true)}>
          Write an announcement
        </button>
      </div>

      <QueryView
        state={state}
        skeleton={<TableSkeleton cols={COLS} label="Loading announcements…" />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState title="Nothing announced yet">Write one, preview who it reaches, then send it.</EmptyState>}
      >
        {(data) => (
          <>
            <div className="table-wrap">
              <table className="tbl">
                <TableHead cols={COLS} />
                <tbody>
                  {data.items.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <span className="cell-main">{b.titleEn}</span>
                        <span className="cell-sub">{b.titleHi}</span>
                      </td>
                      <td>{AUDIENCE_LABELS[b.audience]}</td>
                      <td>
                        <StatusPill map={BROADCAST_STATUS} status={b.status} />
                        {b.sentAt ? <span className="cell-sub">{formatDateTime(b.sentAt, 'en')}</span> : null}
                      </td>
                      <td className="num">{b.status === 'sent' ? b.recipients : '—'}</td>
                      <td className="nowrap">{formatDateTime(b.createdAt, 'en')}</td>
                      <td>
                        <button type="button" className="btn" onClick={() => setOpen(b.id)}>
                          Open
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

      {composing ? (
        <Compose lookup={lookup.data} onClose={() => setComposing(false)} onDone={() => state.reload()} />
      ) : null}
      {/* `key` so opening a different announcement REMOUNTS this panel. Without it the delivery
          log inside keeps its page number, and announcement B is asked for page 3 because A was
          left on page 3 — an empty log on a broadcast that has recipients. */}
      {open ? <Detail key={open} id={open} lookup={lookup.data} onClose={() => setOpen(null)} onChanged={() => state.reload()} /> : null}
    </div>
  );
}

function Compose({ lookup, onClose, onDone }: { lookup: CouponLookup | undefined; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<BroadcastForm>(EMPTY);
  // ADM-41b. Draft is the default and is exactly what this form did before.
  const [later, setLater] = useState(false);
  const [at, setAt] = useState('');
  const errors = validate(form);
  const whenProblem = later ? scheduleError(at) : null;
  const set = <K extends keyof BroadcastForm>(key: K, value: BroadcastForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const toggle = (key: 'cityIds' | 'categoryIds', id: number) =>
    set(key, form[key].includes(id) ? form[key].filter((x) => x !== id) : [...form[key], id]);

  return (
    <FormDialog
      title="Write an announcement"
      confirmLabel={later ? 'Schedule it' : 'Save as a draft'}
      busyLabel="Saving…"
      valid={Object.keys(errors).length === 0 && whenProblem === null}
      describeError={describe}
      onConfirm={() => api.post('/v1/admin/broadcasts', { ...form, ...createSchedule(later ? { mode: 'set', at } : { mode: 'draft' }) })}
      successMessage={
        later
          ? 'Scheduled. It goes out on its own at that time; open it to preview who it reaches.'
          : 'Saved. Open it to preview who it reaches, then send.'
      }
      onClose={onClose}
      onDone={onDone}
    >
      {(tried) => (
        <>
          <FormField id="bc-audience" label="Who it goes to">
            <select className="select" value={form.audience} onChange={(e) => set('audience', e.target.value as Audience)}>
              <option value="customers">Customers</option>
              <option value="vendors">Vendors</option>
            </select>
          </FormField>

          <FormField id="bc-title-en" label="Title (English)" error={tried ? errors.titleEn : undefined} hint={`${form.titleEn.length}/${TITLE_MAX}`}>
            <input className="input" value={form.titleEn} onChange={(e) => set('titleEn', e.target.value)} maxLength={TITLE_MAX + 20} />
          </FormField>
          <FormField id="bc-title-hi" label="शीर्षक (हिन्दी)" error={tried ? errors.titleHi : undefined} hint={`${form.titleHi.length}/${TITLE_MAX}`}>
            <input className="input" value={form.titleHi} onChange={(e) => set('titleHi', e.target.value)} maxLength={TITLE_MAX + 20} />
          </FormField>
          <FormField id="bc-body-en" label="Message (English)" error={tried ? errors.bodyEn : undefined} hint={`${form.bodyEn.length}/${BODY_MAX}`}>
            <textarea className="input" rows={3} value={form.bodyEn} onChange={(e) => set('bodyEn', e.target.value)} maxLength={BODY_MAX + 50} />
          </FormField>
          <FormField
            id="bc-body-hi"
            label="संदेश (हिन्दी)"
            error={tried ? errors.bodyHi : undefined}
            hint={`${form.bodyHi.length}/${BODY_MAX} · Both languages are required: an announcement nobody can read is one nobody acts on.`}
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
            <p className="hint">
              Tick none to reach every category. For vendors this means what they sell; for customers, what they have booked.
            </p>
            <div className="check-grid">
              {(lookup?.categories ?? []).map((c) => (
                <label key={c.id} className="check">
                  <input type="checkbox" checked={form.categoryIds.includes(c.id)} onChange={() => toggle('categoryIds', c.id)} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* ADM-41b. Unticked is the old behaviour exactly: a draft, with no scheduledAt sent. */}
          <fieldset className="field">
            <legend>When</legend>
            <label className="check">
              <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
              <span>Send it automatically at a set time</span>
            </label>
            {later ? (
              <>
                <ScheduleAt id="bc-when" value={at} onChange={setAt} />
                <ScheduleWarnings />
              </>
            ) : (
              <p className="hint">Leave this unticked to save a draft and send it yourself.</p>
            )}
          </fieldset>
        </>
      )}
    </FormDialog>
  );
}

/** One announcement: what it says, who it would reach, and — once sent — who it did. */
function Detail({ id, lookup, onClose, onChanged }: { id: string; lookup: CouponLookup | undefined; onClose: () => void; onChanged: () => void }) {
  const state = useApiQuery<Broadcast>(`/v1/admin/broadcasts/${id}`);
  const preview = useApiQuery<BroadcastPreview>(`/v1/admin/broadcasts/${id}/preview`);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  /** ADM-41: editing before it goes, and the delivery log after. */
  const [editing, setEditing] = useState(false);

  return (
    <div className="box stack" role="region" aria-label="Announcement">
      <div className="row-between">
        <h3>{state.data?.titleEn ?? 'Loading…'}</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>

      <QueryView state={state} skeleton={<p className="muted">Loading…</p>}>
        {(b) => (
          <div className="stack">
            <div className="facts">
              <Fact label="Status">
                <StatusPill map={BROADCAST_STATUS} status={b.status} />
              </Fact>
              <Fact label="Goes to">{targetSummary(b)}</Fact>
              {b.sentAt ? <Fact label="Sent">{formatDateTime(b.sentAt, 'en')}</Fact> : null}
              {b.status === 'sent' ? <Fact label="Reached">{b.recipients}</Fact> : null}
            </div>

            <section className="stack-tight">
              <h4>What each language will see</h4>
              <article className="box">
                <b>{b.titleEn}</b>
                <p>{b.bodyEn}</p>
              </article>
              <article className="box">
                <b>{b.titleHi}</b>
                <p>{b.bodyHi}</p>
              </article>
            </section>

            <QueryView state={preview} skeleton={<p className="muted">Working out who this reaches…</p>}>
              {(p) => (
                <section className="stack-tight">
                  <h4>Who it reaches</h4>
                  <div className="facts">
                    <Fact label="Matches the targeting">{p.counts.matched}</Fact>
                    <Fact label="Will be sent to">{p.counts.reaches}</Fact>
                    <Fact label="In Hindi">{p.counts.hindi}</Fact>
                    <Fact label="In English">{p.counts.english}</Fact>
                    <Fact label="Announcements switched off">{p.counts.optedOut}</Fact>
                    <Fact label="Blocked accounts">{p.counts.blocked}</Fact>
                    {p.counts.alreadySent ? <Fact label="Already received it">{p.counts.alreadySent}</Fact> : null}
                  </div>
                  <p className="hint">
                    People who have switched announcements off still get their booking, payment and handover messages — that is the service they
                    signed up for, not a campaign.
                  </p>
                </section>
              )}
            </QueryView>

            {/* ADM-41. Shown only once it has gone: the rows are written by the send, so before
                one this list is empty by construction. */}
            {hasDeliveryLog(b.status) ? <DeliveryLog key={b.id} broadcastId={b.id} /> : null}

            {canEditBroadcast(b.status) ? (
              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={() => setSending(true)}>
                  Send it
                </button>
                {/* ADM-41. Editable exactly while the server says so — draft or scheduled. */}
                <button type="button" className="btn" onClick={() => setEditing(true)}>
                  Edit
                </button>
                <button type="button" className="btn btn-danger-outline" onClick={() => setCancelling(true)}>
                  Cancel this announcement
                </button>
              </div>
            ) : null}

            {editing ? (
              <EditBroadcast
                broadcast={b}
                lookup={lookup}
                onClose={() => setEditing(false)}
                onDone={() => {
                  state.reload();
                  // The audience is recomputed from the saved targeting, so the preview must go
                  // with it — otherwise the counts beside it would describe the old wording.
                  preview.reload();
                  onChanged();
                }}
              />
            ) : null}

            {sending ? (
              <ActionDialog
                title="Send this announcement?"
                description={`It goes to ${preview.data?.counts.reaches ?? 'everyone matching'} people, in their own language, and cannot be taken back. Sending twice does not announce twice.`}
                confirmLabel="Send it"
                busyLabel="Sending…"
                onConfirm={() => api.post(`/v1/admin/broadcasts/${b.id}/send`)}
                successMessage={(result) => `Sent to ${(result as Broadcast).recipients} people.`}
                onClose={() => setSending(false)}
                onDone={() => {
                  state.reload();
                  preview.reload();
                  onChanged();
                }}
              />
            ) : null}

            {cancelling ? (
              <ActionDialog
                title="Cancel this announcement?"
                description="It stays on the list as cancelled so there is a record of what was planned."
                confirmLabel="Cancel it"
                tone="danger"
                cancelLabel="Keep it"
                onConfirm={() => api.delete(`/v1/admin/broadcasts/${b.id}`)}
                successMessage="Cancelled."
                onClose={() => setCancelling(false)}
                onDone={() => {
                  state.reload();
                  onChanged();
                }}
              />
            ) : null}
          </div>
        )}
      </QueryView>
    </div>
  );
}
