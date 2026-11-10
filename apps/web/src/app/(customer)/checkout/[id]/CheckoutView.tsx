'use client';

// After a cart is sent: one line per vendor, each waiting for that vendor to answer. Nothing is
// charged yet — a vendor who says no never needs a refund. Once some have accepted, "Pay together"
// makes a single Razorpay order for all of them (`payableNowPaise`), and the server allocates the
// money to each booking.
//
// The page polls while anything is still waiting, because a vendor may answer from their phone
// while this tab is open.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RowsSkeleton } from '@/components/States';
import { errorText, formatDateTime, rupees, type CheckoutPaymentOrder, type CheckoutView as Checkout } from '@eventseva/app-shared';
import { BookingStatusBadge } from '@/components/BookingStatusBadge';
import { api, paymentsMode } from '@/lib/api';
import { PaymentCancelled, payWithRazorpay } from '@/lib/razorpay';
import { readUser } from '@/lib/user-cookie';

/** How often to ask again while a vendor still has not answered. */
const POLL_MS = 20_000;

export function CheckoutView({ checkoutId }: { checkoutId: string }) {
  const { t } = useTranslation();
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const payingRef = useRef(false);
  const [payError, setPayError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const view = await api.get<Checkout>(`/v1/checkouts/${checkoutId}`);
      setCheckout(view);
      setError(null);
    } catch (e) {
      setError(errorText(t, e));
    }
  }, [checkoutId, t]);

  // Loaded once, and again on a timer while a vendor has still not answered — they may accept from
  // their phone while this tab is open.
  const waiting = checkout?.bookings.some((b) => b.status === 'requested') ?? true;
  useEffect(() => {
    let live = true;
    const ask = () => {
      void (async () => {
        if (live) await load();
      })();
    };
    ask();
    const id = waiting ? setInterval(ask, POLL_MS) : undefined;
    return () => {
      live = false;
      if (id) clearInterval(id);
    };
  }, [load, waiting]);

  async function pay() {
    if (!checkout) return;
    // A second payment is the worst thing a double click can do here, and `paying` is state: it
    // only reaches the button on the next render. This guard is the one that actually holds.
    if (payingRef.current) return;
    payingRef.current = true;
    setPaying(true);
    setPayError(null);
    try {
      // The order — and its amount — is made by the server from the bookings it decides are payable.
      const order = await api.post<CheckoutPaymentOrder>(`/v1/checkouts/${checkoutId}/pay`);
      const user = readUser();
      const result = await payWithRazorpay({
        order,
        description: t('web.nav.bookings'),
        prefill: { name: user?.name, contact: user?.phone },
      });
      // Only the server's verification confirms anything; this reply is just evidence for it.
      setCheckout(await api.post<Checkout>(`/v1/checkouts/${checkoutId}/pay/verify`, result));
    } catch (e) {
      if (!(e instanceof PaymentCancelled)) setPayError(errorText(t, e));
      await load();
    } finally {
      payingRef.current = false;
      setPaying(false);
    }
  }

  /** Development only: pays without opening Razorpay. The API refuses it unless it runs a fake gateway. */
  async function payDev() {
    if (payingRef.current) return;
    payingRef.current = true;
    setPaying(true);
    setPayError(null);
    try {
      setCheckout(await api.post<Checkout>(`/v1/checkouts/${checkoutId}/pay/dev`));
    } catch (e) {
      setPayError(errorText(t, e));
    } finally {
      payingRef.current = false;
      setPaying(false);
    }
  }

  if (error) {
    return (
      <div className="page">
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      </div>
    );
  }
  if (!checkout) {
    return (
      <div className="page">
        <RowsSkeleton count={3} />
      </div>
    );
  }

  return (
    <div className="page with-aside">
      <div className="stack">
        <h1>{t('booking.sent')}</h1>
        <p className="muted small">{t('booking.replyWithin')}</p>

        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {checkout.bookings.map((b) => (
            <li key={b.id} className="card stack">
              <div className="spread">
                <div className="grow stack" style={{ gap: '0.25rem' }}>
                  <strong>
                    <Link href={`/account/bookings/${b.id}`}>{b.title ?? b.businessName}</Link>
                  </strong>
                  <span className="small muted">{b.businessName}</span>
                  <span className="small">{formatDateTime(b.startsAt)}</span>
                </div>
                <div className="stack" style={{ alignItems: 'flex-end', gap: '0.25rem' }}>
                  <BookingStatusBadge status={b.status} />
                  <span className="price small">{rupees(b.amountPaise)}</span>
                </div>
              </div>
              {b.payNowPaise > 0 && b.status === 'accepted' && (
                <p className="small">
                  {t('booking.payBy')}: {b.payBy ? formatDateTime(b.payBy) : '—'} · <span className="price">{rupees(b.payNowPaise)}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>

      <aside className="aside card stack">
        <h2>{t('payTogether.title', { count: checkout.payableCount })}</h2>
        {checkout.payableCount > 0 ? (
          <>
            <div className="spread">
              <strong>{t('booking.advance')}</strong>
              <strong className="price">{rupees(checkout.payableNowPaise)}</strong>
            </div>
            {payError && (
              <p className="notice notice-error small" role="alert">
                {payError}
              </p>
            )}
            <button className="btn btn-block" type="button" disabled={paying} onClick={() => void pay()}>
              {paying ? t('payment.starting') : t('payTogether.pay', { amount: rupees(checkout.payableNowPaise) })}
            </button>
            {paymentsMode === 'dev' && (
              <button className="btn btn-secondary btn-block" type="button" disabled={paying} onClick={() => void payDev()}>
                {t('payment.devButton')}
              </button>
            )}
            <p className="tiny muted">{t('payment.secure')}</p>
          </>
        ) : waiting ? (
          <p className="muted small">{t('booking.replyWithin')}</p>
        ) : (
          <p className="muted small">{t('payment.notPayable')}</p>
        )}
        <Link className="btn btn-secondary btn-block" href="/account/bookings">
          {t('web.nav.bookings')}
        </Link>
      </aside>
    </div>
  );
}
