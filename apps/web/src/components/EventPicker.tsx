'use client';

// A booking belongs to an event (one wedding, one birthday), and a cart is one event's worth of
// bookings. This picks the event, or makes one — the same shape the app's "Add event" screen sends.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EVENT_TYPES, formatDay, todayIst, type City, type EventSummary, type EventType } from '@eventseva/app-shared';
import { api, errorMessage } from '@/lib/api';

/** The platform refuses a date more than two years out; the form stops before the server has to. */
const lastBookableDay = () => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 2);
  return d.toISOString().slice(0, 10);
};

export function EventPicker({ value, onChange }: { value: EventSummary | null; onChange: (e: EventSummary | null) => void }) {
  const { t } = useTranslation();
  const [events, setEvents] = useState<EventSummary[] | null>(null);
  const [cities, setCities] = useState<City[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({ title: '', eventType: 'wedding' as EventType, eventDate: '', venueAddress: '' });

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [list, cityList] = await Promise.all([api.get<{ items: EventSummary[] }>('/v1/events'), api.get<{ items: City[] }>('/v1/cities')]);
        if (!live) return;
        setEvents(list.items);
        setCities(cityList.items);
        // Only one event: it is almost certainly the one being planned, so start with it chosen.
        if (!value && list.items.length === 1) onChange(list.items[0]);
        if (!list.items.length) setCreating(true);
      } catch (e) {
        if (live) setError(errorMessage(e));
      }
    })();
    return () => {
      live = false;
    };
    // Runs once: re-running on every `value` change would undo the customer's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<EventSummary>('/v1/events', {
        title: form.title.trim(),
        eventType: form.eventType,
        eventDate: form.eventDate,
        cityId: cities[0]?.id,
        venueAddress: form.venueAddress.trim() || undefined,
      });
      setEvents((list) => [created, ...(list ?? [])]);
      onChange(created);
      setCreating(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (events === null && !error) return <p className="muted small">{t('common.loading')}</p>;

  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="field">{t('web.eventPicker.pick')}</legend>

      {events && events.length > 0 && (
        <div className="chips">
          {events.map((e) => (
            <button key={e.id} type="button" className="chip" aria-pressed={value?.id === e.id} onClick={() => onChange(e)}>
              {e.title} · {formatDay(e.eventDate)}
            </button>
          ))}
          <button type="button" className="chip" aria-pressed={creating} onClick={() => setCreating((c) => !c)}>
            + {t('web.eventPicker.create')}
          </button>
        </div>
      )}

      {creating && (
        <form className="stack card-flat" onSubmit={create}>
          <label className="field">
            {t('event.name')}
            <input
              type="text"
              required
              maxLength={80}
              placeholder={t('event.namePlaceholder')}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('event.type')}</legend>
            <div className="chips">
              {EVENT_TYPES.map((type) => (
                <button key={type} type="button" className="chip" aria-pressed={form.eventType === type} onClick={() => setForm({ ...form, eventType: type })}>
                  {t(`eventTypes.${type}` as 'eventTypes.wedding')}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="field">
            {t('event.date')}
            <input type="date" required min={todayIst()} max={lastBookableDay()} value={form.eventDate} onChange={(e) => setForm({ ...form, eventDate: e.target.value })} />
          </label>
          <label className="field">
            {t('event.venue')}
            <input
              type="text"
              maxLength={300}
              placeholder={t('event.venuePlaceholder')}
              value={form.venueAddress}
              onChange={(e) => setForm({ ...form, venueAddress: e.target.value })}
            />
          </label>
          <button className="btn" type="submit" disabled={busy || !form.title.trim() || !form.eventDate}>
            {busy ? t('common.saving') : t('web.eventPicker.create')}
          </button>
        </form>
      )}

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
