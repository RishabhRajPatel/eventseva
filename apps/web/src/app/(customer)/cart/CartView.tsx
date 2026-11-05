'use client';

// The cart: several vendors, one event, sent as one checkout that either books everything or
// nothing. The cart itself is the shared store the app uses, so a cart behaves the same in both.
//
// The total is the server's (`POST /v1/checkouts/quote`) and is sent back with the checkout as
// `expectedTotalPaise`: if a vendor changed a price in between, the server refuses rather than
// booking a different number, and the customer is shown the new total to accept.
import Link from 'next/link';
import { EmptyState } from '@/components/States';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, idempotency, rupees, type CheckoutResult, type Quote } from '@eventseva/app-shared';
import { ApiError, api, errorMessage } from '@/lib/api';
import { cart, useCart } from '@/lib/cart';
import { useLoggedIn } from '@/lib/use-user';

interface CartQuote {
  items: Quote[];
  totalPaise: number;
  advancePaise: number;
  depositPaise: number;
}

export function CartView() {
  const { t } = useTranslation();
  const router = useRouter();
  const { items, bundle } = useCart();

  const loggedIn = useLoggedIn();

  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** One key for this cart, kept across retries; a new one once it has actually checked out. */
  const keys = useRef(idempotency('cart'));
  const sendingRef = useRef(false);
  const [sendError, setSendError] = useState<string | null>(null);

  /**
   * Asks the server what the whole cart costs, whenever the cart changes. `items` comes from the
   * cart store, so it only changes when the cart does; `asked` rises when the checkout was refused
   * for a price change and the page needs the new total.
   */
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!loggedIn || !items.length) return;
    let live = true;
    void (async () => {
      try {
        const priced = await api.post<CartQuote>('/v1/checkouts/quote', { items: items.map((i) => i.request), bundleId: bundle?.id });
        if (live) {
          setQuote(priced);
          setQuoteError(null);
        }
      } catch (e) {
        if (live) {
          setQuote(null);
          setQuoteError(errorMessage(e));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [loggedIn, items, bundle?.id, asked]);

  // An empty cart has no price, whatever the last answer was.
  const total = items.length ? quote : null;

  async function send() {
    if (!total) return;
    // Also guarded here, not only by `disabled`: `sending` is state and lands a render later.
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    try {
      const body = { items: items.map((i) => i.request), bundleId: bundle?.id, expectedTotalPaise: total.totalPaise };
      const checkout = await api.request<CheckoutResult>('POST', '/v1/checkouts', {
        body,
        // The same key returns the same checkout — so it has to be the same key on a retry, which
        // means minting it from the body rather than afresh on every attempt.
        headers: { 'Idempotency-Key': keys.current.keyFor(body) },
      });
      keys.current.done();
      cart.clear();
      router.push(`/checkout/${checkout.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRICE_CHANGED') {
        // Show the new total and let the customer send again, rather than booking it quietly.
        setSendError(e.message);
        setAsked((n) => n + 1);
      } else if (e instanceof ApiError && typeof e.details.itemIndex === 'number') {
        const line = items[e.details.itemIndex];
        setSendError(line ? `${line.serviceTitle} (${line.vendorName}): ${e.message}` : e.message);
      } else {
        setSendError(errorMessage(e));
      }
      sendingRef.current = false;
      setSending(false);
    }
  }

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{t('web.cartPage.heading')}</h1>
          <Link className="btn" href="/login?next=%2Fcart">
            {t('web.book.loginToBook')}
          </Link>
        </div>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="page">
        <EmptyState
          icon="🛒"
          title={t('cart.empty')}
          body={t('cart.emptyBody')}
          actions={
            <Link className="btn" href="/search">
              {t('cart.browse')}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="page with-aside">
      <div className="stack">
        <h1>{t('web.cartPage.heading')}</h1>
        <p className="small muted">{t('web.cartPage.oneEvent')}</p>
        {bundle && (
          <p className="notice notice-info small">
            {t('cart.bundle')}: {bundle.name} · {t('cart.bundleOff', { percent: bundle.discountPercent })}
          </p>
        )}

        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {items.map((item, i) => (
            <li key={item.key} className="card spread">
              <div className="grow stack" style={{ gap: '0.25rem' }}>
                <strong>{item.serviceTitle}</strong>
                <span className="small muted">{item.vendorName}</span>
                <span className="small">{formatDateTime(item.request.startsAt)}</span>
                {total?.items[i] && <span className="price small">{rupees(total.items[i].totalPaise)}</span>}
              </div>
              <button type="button" className="btn btn-danger btn-small" onClick={() => cart.remove(item.key)}>
                {t('cart.remove')}
              </button>
            </li>
          ))}
        </ul>

        <button type="button" className="chip" onClick={() => cart.clear()}>
          {t('cart.clear')}
        </button>
      </div>

      <aside className="aside card stack">
        <h2>{t('booking.total')}</h2>
        {quoteError ? (
          <p className="notice notice-error small" role="alert">
            {quoteError}
          </p>
        ) : !total ? (
          <p className="muted small">{t('common.loading')}</p>
        ) : (
          <>
            <div className="spread">
              <strong>{t('booking.total')}</strong>
              <strong className="price">{rupees(total.totalPaise)}</strong>
            </div>
            <div className="spread small">
              <span>{t('cart.advances')}</span>
              <span className="price">{rupees(total.advancePaise)}</span>
            </div>
            {total.depositPaise > 0 && (
              <div className="spread small">
                <span>{t('payment.policyTitle')}</span>
                <span className="price">{rupees(total.depositPaise)}</span>
              </div>
            )}
            <p className="tiny muted">{t('cart.allOrNone')}</p>
          </>
        )}

        {sendError && (
          <p className="notice notice-error small" role="alert">
            {sendError}
          </p>
        )}

        <button className="btn btn-block" type="button" disabled={!total || sending} onClick={() => void send()}>
          {sending ? t('book.sending') : t('cart.sendAll', { count: items.length })}
        </button>
        <p className="tiny muted">{t('cart.payLater')}</p>
      </aside>
    </div>
  );
}
