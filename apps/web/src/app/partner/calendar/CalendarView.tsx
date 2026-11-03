'use client';

// Which days a vendor is free, and blocking the ones they are not. The grid, what each day sums up
// to, and whether a slot can be blocked all come from `@eventseva/app-shared/vendor-calendar` —
// the same rules the Partner app draws, including the one that matters: a full day cannot be
// blocked while either half is taken, and neither half can be blocked under a booked full day.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SLOTS,
  canBlock,
  formatDay,
  freeDay,
  isPastDay,
  monthGrid,
  shiftMonth,
  slotAction,
  slotsByDay,
  summarizeDay,
  todayIst,
  type CalendarEntry,
  type Slot,
} from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** The colour a day gets at a glance. */
const TONE: Record<string, string> = {
  free: 'var(--white)',
  partial: 'var(--warning-bg)',
  booked: 'var(--mint-light)',
  blocked: 'var(--lavender)',
  past: 'transparent',
};

export function CalendarView() {
  const { t } = useTranslation();
  const today = todayIst();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data, loading, reload } = usePartner<{ month: string; items: CalendarEntry[] }>('/v1/partner/calendar', { month });
  const byDay = slotsByDay(data?.items ?? []);
  const weeks = monthGrid(month);
  const daySlots = picked ? (byDay.get(picked) ?? freeDay()) : null;

  async function toggle(day: string, slot: Slot, block: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (block) await partnerApi.post('/v1/partner/calendar/block', { day, slot });
      else await partnerApi.delete('/v1/partner/calendar/block', { day, slot });
      reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page with-aside">
      <div className="stack">
        <div className="spread">
          <h1>{t('calendar.title')}</h1>
          <div className="row">
            <button type="button" className="chip" aria-label={t('calendar.prevMonth')} onClick={() => setMonth(shiftMonth(month, -1))}>
              ←
            </button>
            <strong>{formatDay(`${month}-01`).replace(/^\d+\s/, '')}</strong>
            <button type="button" className="chip" aria-label={t('calendar.nextMonth')} onClick={() => setMonth(shiftMonth(month, 1))}>
              →
            </button>
          </div>
        </div>

        {loading && <p className="muted">{t('common.loading')}</p>}

        <div className="table-scroll">
          <table className="data" style={{ tableLayout: 'fixed', minWidth: '28rem' }}>
            <caption className="visually-hidden">{t('calendar.title')}</caption>
            <thead>
              <tr>
                {WEEKDAY_KEYS.map((d) => (
                  <th key={d} scope="col" style={{ textAlign: 'center' }}>
                    {t(`calendar.weekdays.${d}` as 'calendar.weekdays.mon')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week, i) => (
                <tr key={i}>
                  {week.map((day, n) => {
                    if (!day) return <td key={n} />;
                    const summary = summarizeDay(byDay.get(day), day, today);
                    return (
                      <td key={n} style={{ padding: '0.25rem', textAlign: 'center' }}>
                        <button
                          type="button"
                          className={`chip${picked === day ? ' selected' : ''}`}
                          style={{ width: '100%', justifyContent: 'center', background: picked === day ? undefined : TONE[summary] }}
                          aria-pressed={picked === day}
                          aria-label={`${formatDay(day)} — ${t(`calendar.summary.${summary}` as 'calendar.summary.free')}`}
                          onClick={() => setPicked(day)}
                        >
                          {Number(day.slice(-2))}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <ul className="chips" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {(['free', 'booked', 'blocked'] as const).map((k) => (
            <li key={k} className="chip" style={{ cursor: 'default', background: TONE[k] }}>
              {t(`calendar.legend.${k}` as 'calendar.legend.free')}
            </li>
          ))}
        </ul>
        <p className="tiny muted">{t('calendar.blockNote')}</p>
      </div>

      <aside className="aside card stack">
        {!picked || !daySlots ? (
          <p className="muted small">{t('calendar.pickDay')}</p>
        ) : (
          <>
            <h2>{formatDay(picked, undefined, true)}</h2>
            {isPastDay(picked, today) && <p className="tiny muted">{t('calendar.pastNote')}</p>}
            {SLOTS.map((slot) => {
              const state = daySlots[slot];
              const action = slotAction(daySlots, slot, picked, today);
              return (
                <div key={slot} className="spread">
                  <span className="grow">
                    <strong>{t(`slot.${slot}` as 'slot.full')}</strong>
                    <br />
                    <span className="small muted">
                      {state.status === 'free' && !canBlock(daySlots, slot, picked, today) && !isPastDay(picked, today)
                        ? t('calendar.state.overlap')
                        : t(`calendar.state.${state.status}` as 'calendar.state.free')}
                    </span>
                  </span>
                  {action === 'open' && state.status === 'booked' && state.bookingId && (
                    <Link className="chip" href={`/partner/bookings/${state.bookingId}`}>
                      {t('common.view')}
                    </Link>
                  )}
                  {(action === 'block' || action === 'unblock') && (
                    <button type="button" className="chip" disabled={busy} onClick={() => void toggle(picked, slot, action === 'block')}>
                      {t(action === 'block' ? 'calendar.block' : 'calendar.unblock')}
                    </button>
                  )}
                </div>
              );
            })}
            {error && (
              <p className="notice notice-error small" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
