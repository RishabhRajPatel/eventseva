'use client';

// One booking, from the vendor's side: what was asked for, what it pays, and the decisions only
// they can make — accept (with a price, if the customer asked for a quotation, and a yes or no to
// each extra), decline, cancel, and the event-day updates the customer watches for.
//
// Every decision is a POST to `/v1/partner/bookings/:id/…`: the same routes the Partner app calls,
// so a request answered here is answered for both.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RowsSkeleton } from '@/components/States';
import { errorText, answerLines, checkPrice, formatDateTime, formatDay, isCancellable, rupees, todayIst, vendorPayout, type Booking, type BookingChange } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';

/** Accepting: a quotation needs a price, and every extra that needs approval needs an answer. */
function AcceptPanel({ booking, onDone }: { booking: Booking; onDone: () => void }) {
  const { t } = useTranslation();
  const needsPrice = booking.bookingType === 'quote';
  const toDecide = (booking.addons ?? []).filter((a) => a.status === 'pending_approval');

  const [price, setPrice] = useState('');
  const [addons, setAddons] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const undecided = toDecide.filter((a) => addons[a.addonId] === undefined);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (needsPrice) {
        const checked = checkPrice(price);
        if (!checked.ok) throw new Error(t(`price.${checked.reason}` as 'price.invalid'));
        body.pricePaise = checked.paise;
      }
      if (toDecide.length) body.addons = toDecide.map((a) => ({ addonId: a.addonId, approve: !!addons[a.addonId] }));
      await partnerApi.post(`/v1/partner/bookings/${booking.id}/accept`, body);
      onDone();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorText(t, e));
      setBusy(false);
    }
  }

  return (
    <section className="card stack">
      <h2>{t('requests.acceptTitle')}</h2>

      {needsPrice && (
        <>
          <p className="small muted">{t('requests.quoteNote')}</p>
          <label className="field">
            {t('requests.yourPrice')}
            <input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
        </>
      )}

      {toDecide.length > 0 && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field">{t('requests.decideEachExtra')}</legend>
          {toDecide.map((a) => (
            <div key={a.addonId} className="spread">
              <span className="grow">
                {a.name} · <span className="price">{rupees(a.pricePaise)}</span>
                {a.note && <span className="small muted"> — {a.note}</span>}
              </span>
              <div className="chips">
                <button type="button" className="chip" aria-pressed={addons[a.addonId] === true} onClick={() => setAddons({ ...addons, [a.addonId]: true })}>
                  {t('requests.addonYes')}
                </button>
                <button type="button" className="chip" aria-pressed={addons[a.addonId] === false} onClick={() => setAddons({ ...addons, [a.addonId]: false })}>
                  {t('requests.addonNo')}
                </button>
              </div>
            </div>
          ))}
        </fieldset>
      )}

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      <button className="btn" type="button" disabled={busy || undecided.length > 0 || (needsPrice && !price.trim())} onClick={() => void accept()}>
        {busy ? t('requests.accepting') : t('requests.accept')}
      </button>
    </section>
  );
}

/** Declining, cancelling: both need a reason the customer reads. */
function ReasonPanel({ title, body, confirm, onSend }: { title: string; body: string; confirm: string; onSend: (reason: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className="card stack">
      <h2>{title}</h2>
      <p className="small muted">{body}</p>
      <label className="field">
        {t('booking.reason')}
        <input type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="btn btn-danger"
        type="button"
        disabled={busy || reason.trim().length < 3}
        onClick={() => {
          setBusy(true);
          setError(null);
          void onSend(reason.trim()).catch((e: unknown) => {
            setError(errorText(t, e));
            setBusy(false);
          });
        }}
      >
        {busy ? t('common.saving') : confirm}
      </button>
    </section>
  );
}

/** Reschedules and extensions the customer asked for; the vendor decides and the server reprices. */
function ChangesPanel({ bookingId }: { bookingId: string }) {
  const { t } = useTranslation();
  const { data, reload } = usePartner<{ items: BookingChange[] }>(`/v1/partner/bookings/${bookingId}/changes`);
  const [busy, setBusy] = useState(false);
  const open = (data?.items ?? []).filter((c) => c.status === 'requested');
  if (!open.length) return null;

  const decide = async (changeId: string, approve: boolean) => {
    setBusy(true);
    try {
      await partnerApi.post(`/v1/partner/bookings/${bookingId}/changes/${changeId}/${approve ? 'approve' : 'reject'}`, approve ? {} : { reason: t('changes.declineTitle') });
      reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack">
      <h2>{t('changes.title')}</h2>
      {open.map((c) => (
        <div key={c.id} className="stack">
          <p className="small">
            {t(`changes.kind.${c.kind}` as 'changes.kind.reschedule')} · {formatDateTime(c.startsAt)} → {formatDateTime(c.endsAt)}
          </p>
          <p className="small muted">
            {c.priceDiffPaise > 0
              ? t('changes.more', { amount: rupees(c.priceDiffPaise) })
              : c.priceDiffPaise < 0
                ? t('changes.less', { amount: rupees(-c.priceDiffPaise) })
                : t('changes.same')}
          </p>
          <div className="row">
            <button className="btn btn-small" type="button" disabled={busy} onClick={() => void decide(c.id, true)}>
              {t('changes.approve')}
            </button>
            <button className="btn btn-danger btn-small" type="button" disabled={busy} onClick={() => void decide(c.id, false)}>
              {t('requests.decline')}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * Opens the chat with this booking's customer. One conversation exists per customer and vendor, so
 * the server either finds it or starts it — which is why this is a POST and not a guessed link.
 * A vendor may only open one from a booking of their own; the server checks that.
 */
function ChatButton({ bookingId }: { bookingId: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  return (
    <button
      className="btn btn-secondary btn-block"
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void partnerApi
          .post<{ id: string }>('/v1/conversations', { bookingId })
          .then((c) => router.push(`/partner/messages/${c.id}`))
          .catch(() => setBusy(false));
      }}
    >
      {t('booking.chat')}
    </button>
  );
}

export function PartnerBookingDetail({ bookingId }: { bookingId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'hi' ? 'hi' : 'en') as Language;
  const { data: booking, error, loading, reload } = usePartner<Booking>(`/v1/partner/bookings/${bookingId}`);

  const [panel, setPanel] = useState<'decline' | 'cancel' | null>(null);
  const [progressBusy, setProgressBusy] = useState(false);

  if (loading)
    return (
      <div className="page">
        <RowsSkeleton count={3} />
      </div>
    );
  if (error || !booking) {
    return (
      <div className="page">
        <p className="notice notice-error" role="alert">
          {error ?? t('engine.notFound')}
        </p>
      </div>
    );
  }

  const answers = answerLines(booking, lang, { yes: t('common.yes'), no: t('common.no') });
  const onEventDay = booking.status === 'confirmed' && booking.day <= todayIst();

  const sendProgress = async (status: 'on_the_way' | 'reached') => {
    setProgressBusy(true);
    try {
      await partnerApi.post(`/v1/partner/bookings/${bookingId}/progress`, { status });
      reload();
    } finally {
      setProgressBusy(false);
    }
  };

  return (
    <div className="page with-aside">
      <div className="stack" style={{ gap: '1.5rem' }}>
        <header className="stack" style={{ gap: '0.25rem' }}>
          <div className="spread">
            <h1>{booking.item.title}</h1>
            <span className="badge badge-neutral">{t(`bookingStatus.${booking.status}` as 'bookingStatus.requested')}</span>
          </div>
          <p className="muted">
            {booking.event.title} · {booking.startsAt ? formatDateTime(booking.startsAt) : formatDay(booking.day)} ·{' '}
            {t(`slot.${booking.slot}` as 'slot.full')}
          </p>
        </header>

        <section className="card stack">
          <h2>{t('booking.customer')}</h2>
          <p>{booking.customer?.name ?? t('booking.customerFallback')}</p>
          {booking.customer?.phone ? (
            <p className="small">
              <a href={`tel:${booking.customer.phone}`}>{booking.customer.phone}</a>
            </p>
          ) : (
            <p className="small muted">{t('booking.phoneAfterConfirm')}</p>
          )}
          {booking.event.venueAddress && (
            <p className="small">
              {t('booking.venue')}: {booking.event.venueAddress}
            </p>
          )}
          {booking.arriveBy && (
            <p className="small">
              {t('booking.arrive')}: {booking.arriveBy}
            </p>
          )}
        </section>

        {answers.length > 0 && (
          <section className="card stack">
            <h2>{t('serviceConfig.questions')}</h2>
            <dl className="stack" style={{ margin: 0 }}>
              {answers.map((a) => (
                <div key={a.key} className="spread small">
                  <dt className="muted">{a.label}</dt>
                  <dd style={{ margin: 0 }}>{a.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        {booking.note && (
          <section className="card stack">
            <h2>{t('booking.reason')}</h2>
            <p className="small">{booking.note}</p>
          </section>
        )}

        {booking.status === 'requested' && <AcceptPanel booking={booking} onDone={reload} />}
        {booking.status === 'confirmed' && <ChangesPanel bookingId={bookingId} />}

        {panel === 'decline' && (
          <ReasonPanel
            title={t('requests.declineTitle')}
            body={t('requests.declineBody')}
            confirm={t('requests.declineConfirm')}
            onSend={async (reason) => {
              await partnerApi.post(`/v1/partner/bookings/${bookingId}/reject`, { reason });
              setPanel(null);
              reload();
            }}
          />
        )}
        {panel === 'cancel' && (
          <ReasonPanel
            title={t('booking.cancelTitle')}
            body={booking.status === 'confirmed' ? t('booking.cancelBodyPaid') : t('booking.cancelBodyUnpaid')}
            confirm={t('booking.cancelConfirm')}
            onSend={async (reason) => {
              await partnerApi.post(`/v1/partner/bookings/${bookingId}/cancel`, { reason });
              setPanel(null);
              reload();
            }}
          />
        )}
      </div>

      <aside className="aside card stack">
        <h2>{t('money.title')}</h2>
        <div className="spread">
          <span>{t('money.bookingTotal')}</span>
          <span className="price">{rupees(booking.amountPaise)}</span>
        </div>
        <hr className="rule" />
        <div className="spread">
          <strong>{t('money.youReceive')}</strong>
          <strong className="price">{rupees(vendorPayout(booking))}</strong>
        </div>
        <div className="spread small">
          <span>{t('money.collectAtEvent')}</span>
          <span className="price">{rupees(booking.balancePaise)}</span>
        </div>

        {onEventDay && (
          <>
            <hr className="rule" />
            <div className="row">
              <button className="btn btn-secondary btn-small" type="button" disabled={progressBusy} onClick={() => void sendProgress('on_the_way')}>
                {t('trip.onTheWay')}
              </button>
              <button className="btn btn-secondary btn-small" type="button" disabled={progressBusy} onClick={() => void sendProgress('reached')}>
                {t('trip.reached')}
              </button>
            </div>
            {booking.progress && <p className="tiny muted">{formatDateTime(booking.progress.at)}</p>}
          </>
        )}

        <ChatButton bookingId={bookingId} />

        {booking.status === 'requested' && (
          <button className="btn btn-danger btn-block" type="button" onClick={() => setPanel(panel === 'decline' ? null : 'decline')}>
            {t('requests.decline')}
          </button>
        )}
        {isCancellable(booking, todayIst()) && (
          <button className="btn btn-danger btn-block" type="button" onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>
            {t('booking.cancel')}
          </button>
        )}

        <Link className="chip" href="/partner/bookings">
          {t('common.back')}
        </Link>
      </aside>
    </div>
  );
}
