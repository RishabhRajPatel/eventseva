'use client';

// One booking: where it is, what was agreed, what is owed and what was paid. Three things here are
// deliberately the server's answer and not this page's arithmetic:
//
//   • the money summary (`…/money`) — paid, due, deposit, refunded, and the payment state;
//   • what cancelling would give back (`…/cancel-preview`) — by the policy saved on the booking,
//     not by today's policy and not by a rule written in the browser;
//   • the payment itself, which is only real once the server has verified the signature.
//
// The answers are shown from the booking's own snapshot of the questions, so a vendor editing their
// form later never changes what this booking says was asked.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RowsSkeleton } from '@/components/States';
import { errorText, answerLines, formatDateTime, formatDay, rupees, type Booking, type CancelPreview, type CashSummary, type MoneySummary, type PaymentOrder } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { BookingStatusBadge } from '@/components/BookingStatusBadge';
import { ChangeRequest } from '@/components/ChangeRequest';
import { RentalSection } from '@/components/RentalSection';
import { ReviewForm } from '@/components/ReviewForm';
import { api, paymentsMode } from '@/lib/api';
import { PaymentCancelled, payWithRazorpay } from '@/lib/razorpay';
import { useLoggedIn } from '@/lib/use-user';
import { readUser } from '@/lib/user-cookie';

/**
 * A booking being paid in cash: what to hand over, and each payment the vendor has recorded. The
 * recording itself is the vendor's, on their phone, with the customer in front of them — this is
 * the customer's copy of it, which is exactly the sort of thing you go to a browser to check.
 */
function CashPanel({ bookingId, booking }: { bookingId: string; booking: Booking }) {
  const { t } = useTranslation();
  const [cash, setCash] = useState<CashSummary | null>(null);

  useEffect(() => {
    let live = true;
    void api
      .get<CashSummary>(`/v1/bookings/${bookingId}/cash`)
      .then((c) => live && setCash(c))
      // Nothing to add to the page if it cannot be read; the money summary above still stands.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bookingId]);

  if (!cash) return null;
  const owed = cash.amountPaise - cash.receivedPaise;

  return (
    <section className="card stack" aria-labelledby="cash-heading">
      <h2 id="cash-heading">{t('cash.title')}</h2>
      {booking.status === 'requested' ? (
        <p className="small">{t('cash.requested')}</p>
      ) : owed > 0 ? (
        <p className="small">{t('cash.payVendor', { amount: rupees(owed) })}</p>
      ) : null}

      <div className="spread small">
        <span>{t('cash.received')}</span>
        <span className="price">{rupees(cash.receivedPaise)}</span>
      </div>
      {cash.depositHeldPaise > 0 && (
        <div className="spread small">
          <span>{t('cash.depositHeld')}</span>
          <span className="price">{rupees(cash.depositHeldPaise)}</span>
        </div>
      )}
      {cash.depositPaise > 0 && cash.depositHeldPaise === 0 && <p className="tiny muted">{t('cash.depositHint')}</p>}

      {cash.receipts.length > 0 && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, gap: '0.25rem' }}>
          {cash.receipts.map((r) => (
            <li key={r.id} className="spread small">
              <span>
                {t(`cash.kind.${r.kind}` as 'cash.kind.advance')} · {formatDateTime(r.createdAt)}
                {r.note ? ` · ${r.note}` : ''}
              </span>
              <span className="price">{rupees(r.amountPaise)}</span>
            </li>
          ))}
        </ul>
      )}

      <p className="tiny muted">{t('cash.wrongHint')}</p>
      <Link className="small" href="/help">
        {t('cash.report')}
      </Link>
    </section>
  );
}

/**
 * Opens the chat with this vendor. One conversation exists per customer and vendor, so the server
 * either finds it or starts it — which is why this is a POST and not a link to an id we guessed.
 */
function ChatButton({ vendorId }: { vendorId: string }) {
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
        void api
          .post<{ id: string }>('/v1/conversations', { vendorId })
          .then((c) => router.push(`/account/messages/${c.id}`))
          .catch(() => setBusy(false));
      }}
    >
      {t('vendor.chat')}
    </button>
  );
}

export function BookingDetail({ bookingId }: { bookingId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'hi' ? 'hi' : 'en') as Language;

  const loggedIn = useLoggedIn();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [money, setMoney] = useState<MoneySummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [preview, setPreview] = useState<CancelPreview | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [b, m] = await Promise.all([
        api.get<Booking>(`/v1/bookings/${bookingId}`),
        // The money summary is not there for a booking that was never priced; its absence is not
        // worth failing the page over.
        api.get<MoneySummary>(`/v1/bookings/${bookingId}/money`).catch(() => null),
      ]);
      setBooking(b);
      setMoney(m);
      setError(null);
    } catch (e) {
      setError(errorText(t, e));
    }
  }, [bookingId, t]);

  useEffect(() => {
    if (!loggedIn) return;
    let live = true;
    void (async () => {
      if (live) await load();
    })();
    return () => {
      live = false;
    };
  }, [loggedIn, load]);

  async function pay() {
    setBusy(true);
    setActionError(null);
    try {
      const order = await api.post<PaymentOrder>(`/v1/bookings/${bookingId}/pay`);
      const user = readUser();
      const result = await payWithRazorpay({ order, description: booking?.item.title ?? 'EventSeva', prefill: { name: user?.name, contact: user?.phone } });
      await api.post(`/v1/bookings/${bookingId}/pay/verify`, result);
    } catch (e) {
      if (!(e instanceof PaymentCancelled)) setActionError(errorText(t, e));
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function payDev() {
    setBusy(true);
    setActionError(null);
    try {
      await api.post(`/v1/bookings/${bookingId}/pay/dev`);
    } catch (e) {
      setActionError(errorText(t, e));
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function openCancel() {
    setActionError(null);
    try {
      setPreview(await api.get<CancelPreview>(`/v1/bookings/${bookingId}/cancel-preview`));
    } catch (e) {
      setActionError(errorText(t, e));
    }
  }

  async function cancel() {
    setBusy(true);
    setActionError(null);
    try {
      await api.post(`/v1/bookings/${bookingId}/cancel`, { reason: reason.trim() });
      setPreview(null);
      await load();
    } catch (e) {
      setActionError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  if (loggedIn === false || error) {
    return (
      <div className="page">
        <p className={error ? 'notice notice-error' : 'muted'} role={error ? 'alert' : undefined}>
          {error ?? t('web.account.notLoggedIn')}
        </p>
        <p>
          <Link href={`/login?next=${encodeURIComponent(`/account/bookings/${bookingId}`)}`}>{t('web.nav.login')}</Link>
        </p>
      </div>
    );
  }
  if (!booking) {
    return (
      <div className="page">
        <RowsSkeleton count={3} />
      </div>
    );
  }

  const answers = answerLines(booking, lang, { yes: t('engineBook.yes'), no: t('engineBook.no') });
  const payable = money?.paymentState === 'awaiting_payment' || money?.paymentState === 'unpaid' || money?.paymentState === 'partly_paid';

  return (
    <div className="page with-aside">
      <div className="stack" style={{ gap: '1.5rem' }}>
        <header className="stack" style={{ gap: '0.5rem' }}>
          <div className="spread">
            <h1>{booking.item.title}</h1>
            <BookingStatusBadge status={booking.status} />
          </div>
          <p className="muted">
            <Link href={`/vendors/${booking.vendor.id}`}>{booking.vendor.businessName}</Link>
          </p>
          <p className="small">{booking.startsAt ? formatDateTime(booking.startsAt) : formatDay(booking.day)}</p>
          <p className="small muted">{t(`status.${booking.status}.title` as 'status.requested.title', { amount: rupees(booking.payNowPaise) })}</p>
        </header>

        {booking.plan && (
          <p className="small">
            {t('engineBook.sectionTitle')}: <strong>{lang === 'hi' ? booking.plan.name.hi : booking.plan.name.en}</strong>
          </p>
        )}

        {answers.length > 0 && (
          <section className="stack">
            <h2>{t('web.account.answers')}</h2>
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

        {booking.addons && booking.addons.length > 0 && (
          <section className="stack">
            <h2>{t('engineBook.extras')}</h2>
            <ul className="stack small" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {booking.addons.map((a) => (
                <li key={a.addonId} className="spread">
                  <span>{a.name}</span>
                  <span className="price">{rupees(a.pricePaise)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {booking.note && (
          <section className="stack">
            <h2>{t('book.note')}</h2>
            <p className="small">{booking.note}</p>
          </section>
        )}

        {booking.payMode === 'cash' && <CashPanel bookingId={bookingId} booking={booking} />}

        {/* Rentals only; the component asks and shows nothing when there is no rental behind it. */}
        <RentalSection booking={booking} onChange={() => void load()} />

        {/* Moving or extending: only engine bookings have exact times to move (a day-and-slot
            booking answers CHANGE_NOT_SUPPORTED), and only while it is still going ahead. */}
        {booking.startsAt && booking.endsAt && ['accepted', 'confirmed'].includes(booking.status) && (
          <ChangeRequest bookingId={bookingId} startsAt={booking.startsAt} endsAt={booking.endsAt} supported={booking.bookingType !== 'slot'} />
        )}

        {booking.status === 'completed' && !booking.reviewed && (
          <ReviewForm bookingId={bookingId} vendorName={booking.vendor.businessName} onDone={() => void load()} />
        )}

        {preview && (
          <section className="card stack" aria-label={t('web.account.cancelTitle')}>
            <h2>{t('cancel.title', { name: booking.vendor.businessName })}</h2>
            {!preview.allowed ? (
              <p className="notice notice-warning small">{preview.reason ?? t('cancel.noRefund')}</p>
            ) : (
              <>
                <p className="small">{t('cancel.daysBefore', { count: preview.daysBefore })}</p>
                <p className="small">
                  {preview.paidPaise === 0
                    ? t('cancel.notPaid')
                    : t('cancel.refundPaid', { amount: rupees(preview.refundPaise), percent: preview.percent, paid: rupees(preview.paidPaise) })}
                </p>
                {preview.depositBackPaise > 0 && <p className="small">{rupees(preview.depositBackPaise)}</p>}
                <label className="field">
                  {t('cancel.reason')}
                  <input type="text" maxLength={200} placeholder={t('cancel.reasonPlaceholder')} value={reason} onChange={(e) => setReason(e.target.value)} />
                </label>
                <div className="row">
                  <button className="btn btn-danger" type="button" disabled={busy || reason.trim().length < 3} onClick={() => void cancel()}>
                    {busy ? t('cancel.busy') : t('cancel.confirm')}
                  </button>
                  <button className="chip" type="button" onClick={() => setPreview(null)}>
                    {t('cancel.keep')}
                  </button>
                </div>
              </>
            )}
          </section>
        )}
      </div>

      <aside className="aside card stack">
        <h2>{t('web.account.money')}</h2>
        {money ? (
          <>
            <div className="spread">
              <span>{t('booking.total')}</span>
              <span className="price">{rupees(money.pricePaise)}</span>
            </div>
            <div className="spread small">
              <span>{t('booking.advancePaid')}</span>
              <span className="price">{rupees(money.paidOnline.advancePaise)}</span>
            </div>
            {money.deposit.requiredPaise > 0 && (
              <div className="spread small">
                <span>{t('payment.policyTitle')}</span>
                <span className="price">{rupees(money.deposit.heldPaise)}</span>
              </div>
            )}
            {money.outstandingPaise > 0 && (
              <div className="spread small">
                <span>{t('booking.balance')}</span>
                <span className="price">{rupees(money.outstandingPaise)}</span>
              </div>
            )}
            {money.refunds.refundedPaise > 0 && (
              <div className="spread small">
                <span>{t('booking.refund')}</span>
                <span className="price">{rupees(money.refunds.refundedPaise)}</span>
              </div>
            )}
          </>
        ) : (
          <p className="muted small">{t('common.loading')}</p>
        )}

        {actionError && (
          <p className="notice notice-error small" role="alert">
            {actionError}
          </p>
        )}

        {payable && booking.payMode !== 'cash' && (
          <>
            <button className="btn btn-block" type="button" disabled={busy} onClick={() => void pay()}>
              {t('bookings.payAdvance', { amount: rupees(booking.payNowPaise) })}
            </button>
            {paymentsMode === 'dev' && (
              <button className="btn btn-secondary btn-block" type="button" disabled={busy} onClick={() => void payDev()}>
                {t('payment.devButton')}
              </button>
            )}
          </>
        )}

        {booking.checkoutId && (
          <Link className="btn btn-secondary btn-block" href={`/checkout/${booking.checkoutId}`}>
            {t('web.account.checkout')}
          </Link>
        )}

        <ChatButton vendorId={booking.vendor.id} />

        {['requested', 'accepted', 'confirmed'].includes(booking.status) && !preview && (
          <button className="btn btn-danger btn-block" type="button" onClick={() => void openCancel()}>
            {t('booking.cancel')}
          </button>
        )}

        {['confirmed', 'completed'].includes(booking.status) && (
          <a className="btn btn-secondary btn-block" href={`/api/v1/bookings/${bookingId}/invoice.html`} target="_blank" rel="noreferrer">
            {t('web.account.invoice')}
          </a>
        )}
      </aside>
    </div>
  );
}
