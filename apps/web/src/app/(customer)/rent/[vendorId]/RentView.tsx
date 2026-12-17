'use client';

// The rental form. The catalogue is asked for with the dates, so each item comes back with how many
// are actually free for that window; `stepQty` and `lineProblem` (shared with the app) keep the
// customer inside the vendor's minimums, maximums and stock before the server has to say no.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RowsSkeleton, Skeleton } from '@/components/States';
import { errorText, RENTAL_TIMES, addDaysTo, cartLines, formatClock, istIso, lineProblem, idempotency, rentalDays, rupees, stepQty, type EventSummary, type Quote, type RentalCart, type RentalCatalogue } from '@eventseva/app-shared';
import { EventPicker } from '@/components/EventPicker';
import { ApiError, api } from '@/lib/api';
import { useLoggedIn } from '@/lib/use-user';

export function RentView({ vendorId, vendorName }: { vendorId: string; vendorName: string }) {
  const { t } = useTranslation();
  const router = useRouter();

  const loggedIn = useLoggedIn();

  const [event, setEvent] = useState<EventSummary | null>(null);
  const [fromTime, setFromTime] = useState('10:00');
  const [untilTime, setUntilTime] = useState('10:00');
  const [days, setDays] = useState(1);
  const [picked, setPicked] = useState<RentalCart>({});

  const [catalogue, setCatalogue] = useState<RentalCatalogue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // One key per order, kept across retries. Minting it inside `send` instead made the header
  // decorative: the server keys on (customer, key), so a retry after a timeout — exactly when the
  // booking may already have been made — asked for a second one and held the stock twice.
  const keys = useRef(idempotency('rent'));
  const sendingRef = useRef(false);

  // Delivered on the event day, collected `days` later.
  const startsAt = event ? istIso(event.eventDate, fromTime) : null;
  const endsAt = event ? istIso(addDaysTo(event.eventDate, days), untilTime) : null;

  useEffect(() => {
    if (!startsAt || !endsAt) return;
    let live = true;
    void (async () => {
      try {
        const res = await api.get<RentalCatalogue>(`/v1/vendors/${vendorId}/rentals`, { from: startsAt, until: endsAt });
        if (live) setCatalogue(res);
      } catch (e) {
        if (live) setError(errorText(t, e));
      }
    })();
    return () => {
      live = false;
    };
  }, [vendorId, startsAt, endsAt, t]);

  const lines = cartLines(picked);
  // What the price would be asked for. An empty string means there is nothing to price yet, and
  // comparing it with the answer below is what makes a stale price disappear the moment anything
  // changes — rather than a total for one basket being booked for another.
  const askKey =
    event && catalogue?.serviceId && lines.length && startsAt && endsAt
      ? JSON.stringify({ eventId: event.id, serviceId: catalogue.serviceId, startsAt, endsAt, lines })
      : '';

  const [priced, setPriced] = useState<{ key: string; quote: Quote | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!askKey) return;
    let live = true;
    const id = setTimeout(() => {
      void (async () => {
        try {
          const quote = await api.post<Quote>('/v1/quotes', JSON.parse(askKey) as Record<string, unknown>);
          if (live) setPriced({ key: askKey, quote, error: null });
        } catch (e) {
          if (live) setPriced({ key: askKey, quote: null, error: errorText(t, e) });
        }
      })();
    }, 400);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [askKey, t]);

  const current = priced?.key === askKey ? priced : null;
  const quote = current?.quote ?? null;
  const quoteError = current?.error ?? null;

  async function send() {
    if (!event || !catalogue?.serviceId || !quote || !startsAt || !endsAt) return;
    // Here as well as on the button: `sending` is state, so two taps dispatched before React
    // re-renders would both get past `disabled`.
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      const body = { eventId: event.id, serviceId: catalogue.serviceId, startsAt, endsAt, lines, expectedTotalPaise: quote.totalPaise };
      const { id } = await api.request<{ id: string }>('POST', '/v1/engine-bookings', {
        body,
        headers: { 'Idempotency-Key': keys.current.keyFor(body) },
      });
      keys.current.done();
      router.push(`/account/bookings/${id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : errorText(t, e));
      sendingRef.current = false;
      setSending(false);
    }
  }

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{t('rent.title')}</h1>
          <p className="muted">{vendorName}</p>
          <Link className="btn" href={`/login?next=${encodeURIComponent(`/rent/${vendorId}`)}`}>
            {t('web.book.loginToBook')}
          </Link>
        </div>
      </div>
    );
  }

  const chargedDays = startsAt && endsAt ? rentalDays(startsAt, endsAt) : 1;

  return (
    <div className="page with-aside">
      <div className="stack" style={{ gap: '1.5rem' }}>
        <header className="stack" style={{ gap: '0.25rem' }}>
          <h1>{t('rent.title')}</h1>
          <p className="muted">
            <Link href={`/vendors/${vendorId}`}>{vendorName}</Link>
          </p>
        </header>

        <EventPicker value={event} onChange={setEvent} />

        {event && (
          <>
            <div className="row">
              <label className="field grow">
                {t('rent.deliveryTime')}
                <select value={fromTime} onChange={(e) => setFromTime(e.target.value)}>
                  {RENTAL_TIMES.map((time) => (
                    <option key={time} value={time}>
                      {formatClock(time)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field grow">
                {t('rent.returnAfter')}
                <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} />
                <span className="help">{t('rent.days', { count: days })}</span>
              </label>
              <label className="field grow">
                {t('rent.pickupTime')}
                <select value={untilTime} onChange={(e) => setUntilTime(e.target.value)}>
                  {RENTAL_TIMES.map((time) => (
                    <option key={time} value={time}>
                      {formatClock(time)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {catalogue === null ? (
              <RowsSkeleton count={4} />
            ) : (
              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {catalogue.items.map((item) => {
                  const qty = picked[item.id] ?? 0;
                  const why = lineProblem(item, qty, chargedDays);
                  return (
                    <li key={item.id} className="card spread">
                      <div className="grow stack" style={{ gap: '0.25rem' }}>
                        <strong>{item.name}</strong>
                        <span className="small price">
                          {t(item.rentPer === 'day' ? 'rent.pricePerDay' : 'rent.pricePer', { price: rupees(item.rentPaise), unit: item.unit })}
                        </span>
                        <span className="tiny muted">
                          {(item.available ?? item.stock) === 0 ? t('rent.noneFree') : t('rent.freeForDates', { count: item.available ?? item.stock })}
                        </span>
                        {why && (
                          <span className="tiny" style={{ color: 'var(--danger)' }}>
                            {t(`rent.problem.${why}` as 'rent.problem.min', { name: item.name, min: item.minQty, max: item.maxQty })}
                          </span>
                        )}
                      </div>
                      <div className="row">
                        <button type="button" className="chip" aria-label="−" onClick={() => setPicked({ ...picked, [item.id]: stepQty(item, qty, -1) })}>
                          −
                        </button>
                        <span className="price" style={{ minWidth: '2rem', textAlign: 'center' }}>
                          {qty}
                        </span>
                        <button type="button" className="chip" aria-label="+" onClick={() => setPicked({ ...picked, [item.id]: stepQty(item, qty, 1) })}>
                          +
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>

      <aside className="aside card stack">
        <h2>{t('web.book.priceTitle')}</h2>
        {!quote ? (
          // Nothing picked yet is a different thing from a price still arriving.
          lines.length ? <Skeleton width="7rem" height="1.25rem" /> : <p className="muted small">{t('cart.empty')}</p>
        ) : (
          <>
            <ul className="stack small" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.25rem' }}>
              {quote.lines.map((l, i) => (
                <li key={`${l.code}-${i}`} className="spread">
                  <span>
                    {l.label}
                    {l.qty > 1 ? ` × ${l.qty}` : ''}
                  </span>
                  <span className="price">{rupees(l.amountPaise)}</span>
                </li>
              ))}
            </ul>
            <hr className="rule" />
            <div className="spread">
              <strong>{t('booking.total')}</strong>
              <strong className="price">{rupees(quote.totalPaise)}</strong>
            </div>
            <div className="spread small">
              <span>{t('booking.advance')}</span>
              <span className="price">{rupees(quote.advancePaise)}</span>
            </div>
            {quote.depositPaise > 0 && (
              <div className="spread small">
                <span>{t('payment.policyTitle')}</span>
                <span className="price">{rupees(quote.depositPaise)}</span>
              </div>
            )}
          </>
        )}

        {(error ?? quoteError) && (
          <p className="notice notice-error small" role="alert">
            {error ?? quoteError}
          </p>
        )}

        <button className="btn btn-block" type="button" disabled={!quote || sending} onClick={() => void send()}>
          {sending ? t('book.sending') : t('book.send')}
        </button>
      </aside>
    </div>
  );
}
