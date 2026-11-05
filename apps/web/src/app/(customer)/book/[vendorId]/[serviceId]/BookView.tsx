'use client';

// The booking form. Every choice on it — the plans, the durations, the counts, the questions, the
// extras, which days and start times are offered — is read from the service's own configuration,
// and the request it builds comes from `toRequest` in @eventseva/app-shared, the same function the
// Android app calls with the same form. So a service configured from either app books identically
// from either app.
//
// Nothing here works out a price. The total shown is `POST /v1/quotes`, re-asked whenever a choice
// changes, and the booking is sent with `expectedTotalPaise` so the server refuses it rather than
// charging a number the customer never saw.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DAY_OFFSETS,
  START_TIMES,
  addDaysTo,
  answerErrors,
  asksDuration,
  carModes,
  countKind,
  defaultHours,
  durationChoices,
  formProblem,
  formatClock,
  istIso,
  idempotency,
  offsetDay,
  rupees,
  startProblem,
  toRequest,
  visibleQuestions,
  withPlan,
  type EngineBookingRequest,
  type EngineForm,
  type EventSummary,
  type PayMode,
  type Place,
  type PublicEngineService,
  type Quote,
  type ServiceDay,
} from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { AnswerField } from '@/components/AnswerField';
import { EventPicker } from '@/components/EventPicker';
import { PlaceField } from '@/components/PlaceField';
import { ApiError, api, errorMessage } from '@/lib/api';
import { cart } from '@/lib/cart';
import { useLoggedIn } from '@/lib/use-user';

interface Props {
  vendorId: string;
  vendorName: string;
  service: PublicEngineService;
  lang: Language;
}

export function BookView({ vendorId, vendorName, service, lang }: Props) {
  const { t } = useTranslation();
  const router = useRouter();

  const loggedIn = useLoggedIn();

  const [event, setEvent] = useState<EventSummary | null>(null);
  // The event is held on its own and folded into the form below, rather than copied into it: one
  // place for each fact, and no effect needed to keep the copy up to date.
  const [form, setForm] = useState<Omit<EngineForm, 'eventId' | 'eventDay'>>(() => ({
    dayOffset: 0,
    startTime: '18:00',
    hours: defaultHours(service),
    count: '',
    mode: carModes(service)[0],
    pickup: null,
    destination: null,
    answers: {},
    addons: {},
    note: '',
    planId: service.plans?.[0]?.id,
  }));

  /** The form as the engine wants it: the choices on screen, plus the event they are for. */
  const full: EngineForm = useMemo(
    () => ({ ...form, eventId: event?.id ?? '', eventDay: event?.eventDate ?? '' }),
    [form, event?.id, event?.eventDate],
  );

  // The plan changes the price and the rules, so everything below reads the service "as this plan
  // books it" — exactly what the server will price.
  const chosen = useMemo(() => withPlan(service, form.planId), [service, form.planId]);
  const kind = countKind(service.bookingType);
  const day = event ? offsetDay(event.eventDate, form.dayOffset) : '';

  // ---- what the vendor has free that day ----
  const [dayView, setDayView] = useState<{ date: string; view: ServiceDay | null } | null>(null);
  useEffect(() => {
    if (!day) return;
    let live = true;
    void (async () => {
      try {
        const view = await api.get<ServiceDay>(`/v1/vendors/${vendorId}/engine-services/${service.id}/day`, { date: day, planId: form.planId });
        if (live) setDayView({ date: day, view });
      } catch {
        // The day view only greys things out early; without it the server still refuses a bad time.
        if (live) setDayView({ date: day, view: null });
      }
    })();
    return () => {
      live = false;
    };
  }, [vendorId, service.id, day, form.planId]);

  // An answer for an older day is not an answer for this one, so it reads as "still loading".
  const today = dayView?.date === day ? dayView.view : null;
  const dayLoading = !!day && dayView?.date !== day;

  const minutes = asksDuration(service.bookingType) ? form.hours * 60 : (chosen.rules.perPersonMin ?? 30) * Math.max(1, Number(form.count) || 1);
  const timeProblem = useCallback(
    (time: string) => (today && day ? startProblem(today, istIso(day, time), minutes) : null),
    [today, day, minutes],
  );

  // ---- the server's price ----
  const [priced, setPriced] = useState<{ key: string; quote: Quote | null; error: string | null } | null>(null);
  const problem = event ? formProblem(chosen, full) : 'plan';

  const request = useMemo(() => (event ? toRequest(chosen, full) : null), [chosen, full, event]);
  const requestKey = request && !problem ? JSON.stringify(request) : '';

  useEffect(() => {
    if (!requestKey) return;
    let live = true;
    // A short wait, so typing a guest count does not ask for a price on every keystroke.
    const id = setTimeout(() => {
      void (async () => {
        try {
          const quote = await api.post<Quote>('/v1/quotes', JSON.parse(requestKey) as EngineBookingRequest);
          if (live) setPriced({ key: requestKey, quote, error: null });
        } catch (e) {
          if (live) setPriced({ key: requestKey, quote: null, error: errorMessage(e) });
        }
      })();
    }, 400);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [requestKey]);

  // A price belongs to the choices it was asked for. Changing anything makes it stale at once,
  // which is what stops a total from one set of choices being booked with another.
  const current = priced?.key === requestKey ? priced : null;
  const quote = current?.quote ?? null;
  const quoteError = current?.error ?? null;
  const quoting = !!requestKey && !current;

  // ---- sending ----
  const [sending, setSending] = useState(false);
  /** Survives re-renders, so a retry of the same booking carries the key the first attempt used. */
  const keys = useRef(idempotency());
  const sendingRef = useRef(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [tried, setTried] = useState(false);

  // Paying the vendor in person, when this service allows it. The choice is the customer's and is
  // made here, before booking; what the vendor later collects is recorded on their phone. Asking a
  // vendor who does not take cash is not an option, so the answer is forced back to online.
  const [payModeChoice, setPayMode] = useState<PayMode>('online');
  const payMode: PayMode = service.cashAllowed ? payModeChoice : 'online';

  async function bookNow() {
    setTried(true);
    if (!request || !quote) return;
    // The guard is here as well as on the button: `sending` is state, so two clicks dispatched
    // before React re-renders would both get past `disabled`.
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    try {
      const body = { ...request, expectedTotalPaise: quote.totalPaise, ...(payMode === 'cash' ? { payMode } : {}) };
      const { id } = await api.request<{ id: string }>('POST', '/v1/engine-bookings', {
        body,
        // One key per request, held across retries — a fresh key each time would make the header
        // decorative and a retry after a timeout a second booking.
        headers: { 'Idempotency-Key': keys.current.keyFor(body) },
      });
      keys.current.done();
      router.push(`/account/bookings/${id}`);
    } catch (e) {
      // The vendor changed the price between the quote and the request: show the new one and let
      // the customer decide, rather than booking a total they never agreed to.
      if (e instanceof ApiError && e.code === 'PRICE_CHANGED') {
        // Dropping the old price makes the form ask for a new one; nothing is booked meanwhile.
        setPriced(null);
        setSendError(e.message);
      } else {
        setSendError(errorMessage(e));
      }
      sendingRef.current = false;
      setSending(false);
    }
  }

  function addToCart() {
    setTried(true);
    if (!request) return;
    const result = cart.add({ vendorId, vendorName, serviceTitle: service.title, request });
    if (result === 'full') return setSendError(t('cart.full'));
    if (result === 'otherEvent') return setSendError(t('cart.otherEvent'));
    router.push('/cart');
  }

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{service.title}</h1>
          <p className="muted">{vendorName}</p>
          <Link className="btn" href={`/login?next=${encodeURIComponent(`/book/${vendorId}/${service.id}`)}`}>
            {t('web.book.loginToBook')}
          </Link>
        </div>
      </div>
    );
  }

  const questions = visibleQuestions(chosen.questions, form.answers);
  const errors = answerErrors(chosen.questions, form.answers);
  // A question the customer has not reached yet is not a mistake. Its error waits until they have
  // answered it, or until they have tried to book and need telling what is left.
  const showError = (key: string) => touched.has(key) || tried;
  const set = (patch: Partial<Omit<EngineForm, 'eventId' | 'eventDay'>>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div className="page with-aside">
      {/* A div, not a form: the event picker below has its own, and a form inside a form is
          dropped by the browser. Nothing here submits — the sidebar's buttons do the work. */}
      <div className="stack" style={{ gap: '1.5rem' }}>
        <header className="stack" style={{ gap: '0.25rem' }}>
          <h1>{service.title}</h1>
          <p className="muted">
            <Link href={`/vendors/${vendorId}`}>{vendorName}</Link>
          </p>
          {service.description && <p className="small">{service.description}</p>}
        </header>

        <EventPicker value={event} onChange={setEvent} />

        {service.plans && service.plans.length > 0 && (
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('engineBook.sectionTitle')}</legend>
            <div className="chips">
              {service.plans.map((p) => (
                <button key={p.id} type="button" className="chip" aria-pressed={form.planId === p.id} onClick={() => set({ planId: p.id })}>
                  {lang === 'hi' ? p.name.hi : p.name.en}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {event && (
          <>
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="field">{t('engineBook.day')}</legend>
              <div className="chips">
                {DAY_OFFSETS.map((offset) => {
                  const d = addDaysTo(event.eventDate, offset);
                  return (
                    <button key={offset} type="button" className="chip" aria-pressed={form.dayOffset === offset} onClick={() => set({ dayOffset: offset })}>
                      {d}
                    </button>
                  );
                })}
              </div>
              {today && !today.open && <p className="notice notice-warning small">{t('web.book.closedThatDay')}</p>}
            </fieldset>

            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="field">{t('engineBook.startTime')}</legend>
              {dayLoading && <p className="tiny muted">{t('web.book.availability')}</p>}
              <div className="chips">
                {START_TIMES.map((time) => {
                  const why = timeProblem(time);
                  return (
                    <button
                      key={time}
                      type="button"
                      className="chip"
                      aria-pressed={form.startTime === time}
                      disabled={!!why || (today ? !today.open : false)}
                      title={why ? t('web.book.startUnavailable') : undefined}
                      onClick={() => set({ startTime: time })}
                    >
                      {formatClock(time)}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {asksDuration(service.bookingType) && (
              <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field">{t('engineBook.howLong')}</legend>
                <div className="chips">
                  {durationChoices(chosen).map((h) => (
                    <button key={h} type="button" className="chip" aria-pressed={form.hours === h} onClick={() => set({ hours: h })}>
                      {h >= 24 && h % 24 === 0 ? t('engineBook.days', { count: h / 24 }) : t('engineBook.hours', { count: h })}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            {kind && (
              <label className="field">
                {t('engineBook.count')}
                <input
                  type="number"
                  inputMode="numeric"
                  min={chosen.rules.minQty ?? service.minGuests ?? 1}
                  max={chosen.rules.maxQty ?? service.maxGuests ?? undefined}
                  value={form.count}
                  onChange={(e) => set({ count: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                  aria-invalid={problem === 'count' || problem === 'countRange' ? true : undefined}
                />
                {(problem === 'count' || problem === 'countRange') && <span className="help">{t('engineBook.countRange')}</span>}
              </label>
            )}

            {service.bookingType === 'transport' && (
              <>
                {carModes(service).length > 1 && (
                  <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="field">{t('engineBook.mode')}</legend>
                    <div className="chips">
                      {carModes(service).map((m) => (
                        <button key={m} type="button" className="chip" aria-pressed={form.mode === m} onClick={() => set({ mode: m })}>
                          {t(`engineBook.modes.${m}` as 'engineBook.modes.with_driver')}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                )}
                <PlaceField
                  label={t('engineBook.pickup')}
                  value={form.pickup}
                  onChange={(p: Place | null) => set({ pickup: p })}
                  venue={event.venueLocation ? { address: event.venueAddress, location: event.venueLocation } : null}
                />
                <PlaceField
                  label={t('engineBook.destination')}
                  value={form.destination}
                  onChange={(p: Place | null) => set({ destination: p })}
                  venue={event.venueLocation ? { address: event.venueAddress, location: event.venueLocation } : null}
                />
              </>
            )}

            {questions.length > 0 && (
              <section className="stack">
                <h2>{t('engineBook.service')}</h2>
                {questions.map((f) => (
                  <AnswerField
                    key={f.key}
                    field={f}
                    lang={lang}
                    value={form.answers[f.key]}
                    error={showError(f.key) ? (errors[f.key] ?? null) : null}
                    onChange={(v) => {
                      setTouched((old) => new Set(old).add(f.key));
                      setForm((old) => ({ ...old, answers: { ...old.answers, [f.key]: v } }));
                    }}
                  />
                ))}
              </section>
            )}

            {service.addons.length > 0 && (
              <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field">{t('engineBook.extras')}</legend>
                {service.addons.map((a) => (
                  <label key={a.id} className="row">
                    <input
                      type="checkbox"
                      checked={!!form.addons[a.id]?.on}
                      style={{ width: 'auto', minHeight: 0 }}
                      onChange={(e) =>
                        setForm((old) => ({ ...old, addons: { ...old.addons, [a.id]: { on: e.target.checked, note: old.addons[a.id]?.note ?? '' } } }))
                      }
                    />
                    <span className="grow">
                      {a.name} · <span className="price">{rupees(a.pricePaise)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}

            <label className="field">
              {t('book.note')}
              <textarea maxLength={1000} placeholder={t('book.notePlaceholder')} value={form.note} onChange={(e) => set({ note: e.target.value })} />
            </label>
          </>
        )}
      </div>

      <aside className="aside card stack">
        <h2>{t('web.book.priceTitle')}</h2>
        {!event ? (
          <p className="muted small">{t('web.eventPicker.needed')}</p>
        ) : quoting ? (
          <p className="muted small">{t('common.loading')}</p>
        ) : quote ? (
          <>
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.25rem' }}>
              {quote.lines.map((l, i) => (
                <li key={`${l.code}-${i}`} className="spread small">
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
            {quote.priceKind === 'indicative' && <p className="notice notice-warning small">{t('cart.indicative')}</p>}
            {quote.notes.map((n) => (
              <p key={n} className="tiny muted">
                {n}
              </p>
            ))}
          </>
        ) : quoteError ? (
          <p className="notice notice-error small" role="alert">
            {quoteError}
          </p>
        ) : (
          // Nothing has gone wrong yet: the form is simply not finished. Say which part.
          <p className="muted small">{t(`web.book.needs.${problem ?? 'answers'}` as 'web.book.needs.answers')}</p>
        )}

        {service.cashAllowed && (
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: '0.375rem' }}>
            <legend className="field">{t('payMode.title')}</legend>
            <div className="chips">
              {(['online', 'cash'] as const).map((m) => (
                <button key={m} type="button" className="chip" aria-pressed={payMode === m} onClick={() => setPayMode(m)}>
                  {t(`payMode.${m}` as 'payMode.online')}
                </button>
              ))}
            </div>
            <span className="help">{t(payMode === 'cash' ? 'payMode.cashHint' : 'payMode.onlineHint')}</span>
          </fieldset>
        )}

        {sendError && (
          <p className="notice notice-error small" role="alert">
            {sendError}
          </p>
        )}

        <button className="btn btn-block" type="button" disabled={!quote || sending} onClick={() => void bookNow()}>
          {sending ? t('book.sending') : t('web.book.bookNow')}
        </button>
        {/* The cart pays for everything in it at once, online. A booking the customer will settle
            in cash with this one vendor does not belong in it. */}
        {payMode === 'online' && (
          <button className="btn btn-secondary btn-block" type="button" disabled={!quote || sending} onClick={addToCart}>
            {t('web.book.addToCart')}
          </button>
        )}
        <p className="tiny muted">{payMode === 'cash' && quote ? t('payMode.footerCash', { total: rupees(quote.totalPaise) }) : t('book.noPaymentNow')}</p>
      </aside>
    </div>
  );
}
