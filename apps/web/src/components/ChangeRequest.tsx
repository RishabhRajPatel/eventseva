'use client';

// Asking to move a booking or make it longer. The vendor decides, and the server works out what the
// difference costs — `movedTimes` and `extendedEnd` here are the same helpers the app uses, so both
// ask for the same new times.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EXTEND_HOURS,
  START_TIMES,
  extendedEnd,
  formatClock,
  formatDateTime,
  istDayOf,
  movedTimes,
  rupees,
  type BookingChange,
} from '@eventseva/app-shared';
import { api, errorMessage } from '@/lib/api';

interface Props {
  bookingId: string;
  startsAt: string;
  endsAt: string;
  /** Day + slot bookings cannot be moved this way; the API answers CHANGE_NOT_SUPPORTED. */
  supported: boolean;
}

export function ChangeRequest({ bookingId, startsAt, endsAt, supported }: Props) {
  const { t } = useTranslation();
  const [changes, setChanges] = useState<BookingChange[] | null>(null);
  const [kind, setKind] = useState<'reschedule' | 'extension'>('reschedule');
  const [day, setDay] = useState(istDayOf(startsAt));
  const [time, setTime] = useState('18:00');
  const [hours, setHours] = useState<number>(EXTEND_HOURS[0]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await api.get<{ items: BookingChange[] }>(`/v1/bookings/${bookingId}/changes`);
        if (live) setChanges(res.items);
      } catch {
        // Not every booking has this; an empty list reads the same as none.
        if (live) setChanges([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [bookingId]);

  const open = changes?.find((c) => c.status === 'requested') ?? null;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const times = kind === 'extension' ? { endsAt: extendedEnd(endsAt, hours) } : movedTimes(startsAt, endsAt, day, time);
      const created = await api.post<BookingChange>(`/v1/bookings/${bookingId}/changes`, { kind, ...times, reason: reason.trim() || undefined });
      setChanges((list) => [created, ...(list ?? [])]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(changeId: string) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/v1/bookings/${bookingId}/changes/${changeId}/cancel`);
      setChanges((list) => (list ?? []).map((c) => (c.id === changeId ? { ...c, status: 'cancelled' } : c)));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) return null;

  return (
    <section className="card stack" aria-labelledby="changes-heading">
      <h2 id="changes-heading">{t('changes.title')}</h2>

      {changes?.length ? (
        <ul className="stack small" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {changes.map((c) => (
            <li key={c.id} className="spread">
              <span>
                {t(`changes.kind.${c.kind}` as 'changes.kind.reschedule')} · {formatDateTime(c.startsAt)} → {formatDateTime(c.endsAt)}
                <br />
                <span className="muted">
                  {t(`changes.status.${c.status}` as 'changes.status.requested')}
                  {' · '}
                  {c.priceDiffPaise > 0
                    ? t('changes.more', { amount: rupees(c.priceDiffPaise) })
                    : c.priceDiffPaise < 0
                      ? t('changes.less', { amount: rupees(-c.priceDiffPaise) })
                      : t('changes.same')}
                </span>
              </span>
              {c.status === 'requested' && (
                <button type="button" className="chip" disabled={busy} onClick={() => void withdraw(c.id)}>
                  {t('changes.withdraw')}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {/* One open request at a time: the API answers CHANGE_PENDING otherwise. */}
      {!open && (
        <>
          <div className="chips">
            {(['reschedule', 'extension'] as const).map((k) => (
              <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {t(`changes.kind.${k}` as 'changes.kind.reschedule')}
              </button>
            ))}
          </div>

          {kind === 'reschedule' ? (
            <div className="row">
              <label className="field grow">
                {t('event.date')}
                <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
              </label>
              <label className="field grow">
                {t('engineBook.startTime')}
                <select value={time} onChange={(e) => setTime(e.target.value)}>
                  {START_TIMES.map((s) => (
                    <option key={s} value={s}>
                      {formatClock(s)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : (
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="field">{t('changes.howMuchLonger')}</legend>
              <div className="chips">
                {EXTEND_HOURS.map((h) => (
                  <button key={h} type="button" className="chip" aria-pressed={hours === h} onClick={() => setHours(h)}>
                    {h >= 24 ? t('engineBook.days', { count: h / 24 }) : t('engineBook.hours', { count: h })}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          <label className="field">
            {t('changes.why')}
            <input type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>

          <p className="tiny muted">{t('changes.priceNote')}</p>
          {error && (
            <p className="notice notice-error small" role="alert">
              {error}
            </p>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => void send()}>
            {busy ? t('common.saving') : t('changes.send')}
          </button>
        </>
      )}
    </section>
  );
}
