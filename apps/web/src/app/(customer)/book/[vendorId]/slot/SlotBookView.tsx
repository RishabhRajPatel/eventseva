'use client';

// Day-and-slot booking. The vendor's busy days come from `…/availability?month=`, which is what
// greys out a slot before the customer picks it; the server still refuses a clash, so this is help
// rather than enforcement.
//
// The price shown is `unit price × quantity`, the same arithmetic the server does and the same the
// app shows — and it is sent as `expectedTotalPaise`, so a price the vendor changed in between
// stops the booking instead of surprising the customer.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  COUNTED_UNITS,
  SLOTS,
  formatDay,
  rupees,
  type Booking,
  type EventSummary,
  type Package,
  type Service,
  type Slot,
  type VendorDetail,
} from '@eventseva/app-shared';
import { EventPicker } from '@/components/EventPicker';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useLoggedIn } from '@/lib/use-user';

interface Props {
  vendor: VendorDetail;
  service?: Service;
  vendorPackage?: Package;
}

export function SlotBookView({ vendor, service, vendorPackage }: Props) {
  const { t } = useTranslation();
  const router = useRouter();

  const loggedIn = useLoggedIn();

  const [event, setEvent] = useState<EventSummary | null>(null);
  const [slot, setSlot] = useState<Slot>('full');
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<{ day: string; slot: Slot }[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const title = service?.title ?? vendorPackage?.title ?? '';
  const unitPaise = service?.pricePaise ?? vendorPackage?.pricePaise ?? 0;
  // A package is one price; a service may be priced per plate, per hour and so on.
  const countsUnits = !!service && COUNTED_UNITS.includes(service.unit);
  const qty = countsUnits ? Number(quantity) : 1;
  const validQty = !countsUnits || (/^\d{1,6}$/.test(quantity.trim()) && qty >= 1);
  const totalPaise = validQty ? unitPaise * qty : 0;

  // Busy days for the event's month, so a slot that is already taken is not offered.
  const month = event?.eventDate.slice(0, 7);
  useEffect(() => {
    if (!month) return;
    let live = true;
    void (async () => {
      try {
        const res = await api.get<{ busy: { day: string; slot: Slot }[] }>(`/v1/vendors/${vendor.id}/availability`, { month });
        if (live) setBusy(res.busy);
      } catch {
        if (live) setBusy([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [vendor.id, month]);

  const taken = useMemo(() => {
    if (!event) return new Set<Slot>();
    const onDay = busy.filter((b) => b.day === event.eventDate).map((b) => b.slot);
    // A full-day booking blocks both halves, and either half blocks the full day.
    const out = new Set<Slot>(onDay);
    if (onDay.includes('full')) SLOTS.forEach((s) => out.add(s));
    if (onDay.includes('day') || onDay.includes('night')) out.add('full');
    return out;
  }, [busy, event]);

  async function send() {
    if (!event) return;
    setSending(true);
    setError(null);
    try {
      const booking = await api.post<Booking>('/v1/bookings', {
        eventId: event.id,
        vendorId: vendor.id,
        serviceId: service?.id,
        packageId: vendorPackage?.id,
        slot,
        quantity: countsUnits ? qty : undefined,
        note: note.trim() || undefined,
        expectedTotalPaise: totalPaise,
      });
      router.push(`/account/bookings/${booking.id}`);
    } catch (e) {
      // PRICE_CHANGED carries the new total; showing it is better than booking it quietly.
      setError(e instanceof ApiError ? e.message : errorMessage(e));
      setSending(false);
    }
  }

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{title}</h1>
          <p className="muted">{vendor.businessName}</p>
          <Link className="btn" href={`/login?next=${encodeURIComponent(`/book/${vendor.id}/slot?${service ? `serviceId=${service.id}` : `packageId=${vendorPackage?.id}`}`)}`}>
            {t('web.book.loginToBook')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page with-aside">
      {/* A div, not a form: the event picker below has its own, and a form inside a form is
          dropped by the browser. Nothing here submits — the sidebar's buttons do the work. */}
      <div className="stack" style={{ gap: '1.5rem' }}>
        <header className="stack" style={{ gap: '0.25rem' }}>
          <h1>{title}</h1>
          <p className="muted">
            <Link href={`/vendors/${vendor.id}`}>{vendor.businessName}</Link>
          </p>
          {vendorPackage && <p className="small">{vendorPackage.items.join(' · ')}</p>}
        </header>

        <EventPicker value={event} onChange={setEvent} />

        {event && (
          <>
            <p className="small muted">{formatDay(event.eventDate, undefined, true)}</p>

            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="field">{t('book.time')}</legend>
              <div className="chips">
                {SLOTS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="chip"
                    aria-pressed={slot === s}
                    disabled={taken.has(s)}
                    title={taken.has(s) ? t('book.slotBooked') : undefined}
                    onClick={() => setSlot(s)}
                  >
                    {t(`slots.${s}.label` as 'slots.full.label')}
                  </button>
                ))}
              </div>
              {taken.has(slot) && <p className="notice notice-warning small">{t('book.slotTaken')}</p>}
            </fieldset>

            {countsUnits && service && (
              <label className="field">
                {t(`quantity.${service.unit}` as 'quantity.per_event')}
                <input
                  type="number"
                  inputMode="numeric"
                  min={service.minGuests ?? 1}
                  max={service.maxGuests ?? undefined}
                  placeholder={t('book.quantityPlaceholder')}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  aria-invalid={quantity !== '' && !validQty ? true : undefined}
                />
                {quantity !== '' && !validQty && <span className="help">{t('book.quantityBad')}</span>}
              </label>
            )}

            <label className="field">
              {t('book.note')}
              <textarea maxLength={500} placeholder={t('book.notePlaceholder')} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </>
        )}
      </div>

      <aside className="aside card stack">
        <h2>{t('book.estimateTitle')}</h2>
        {!event ? (
          <p className="muted small">{t('web.eventPicker.needed')}</p>
        ) : countsUnits && !validQty ? (
          <p className="muted small">{t('book.estimateNeedsQty')}</p>
        ) : (
          <>
            <div className="spread">
              <strong>{t('booking.total')}</strong>
              <strong className="price">{rupees(totalPaise)}</strong>
            </div>
            <p className="tiny muted">{t('book.estimateNote')}</p>
          </>
        )}

        {error && (
          <p className="notice notice-error small" role="alert">
            {error}
          </p>
        )}

        <button
          className="btn btn-block"
          type="button"
          disabled={!event || sending || taken.has(slot) || (countsUnits && !validQty)}
          onClick={() => void send()}
        >
          {sending ? t('book.sending') : t('book.send')}
        </button>
        <p className="tiny muted">{t('book.noPaymentNow')}</p>
      </aside>
    </div>
  );
}
