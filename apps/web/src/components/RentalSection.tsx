'use client';

// A rental booking on the customer's booking page: the items as booked, where the order has got
// to, the security deposit, and the damage or missing-item charges to accept or dispute.
//
// None of the fulfilment *steps* are here on purpose. Preparing, loading, dispatching, delivering
// and taking the items back are things the vendor does standing in a godown or at a venue, with a
// photograph taken on the spot — they stay in the Partner app, which is where the camera and the
// person are. What a browser is good for is the other half: watching where the order is, and
// deciding about money. An unanswered charge counts as accepted after `replyBy`, so answering one
// is exactly the sort of thing a customer sits down to do.
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, rupees, type Booking, type RentalCharge, type RentalView } from '@eventseva/app-shared';
import { api, errorMessage, paymentsMode } from '@/lib/api';
import { PaymentCancelled, payWithRazorpay } from '@/lib/razorpay';
import { readUser } from '@/lib/user-cookie';
import type { PaymentOrder } from '@eventseva/app-shared';

/** The steps a rental goes through, in order, as the customer app shows them. */
const STEPS = ['confirmed', 'preparing', 'dispatched', 'delivered', 'return_pending', 'returned_verified'] as const;

const CHARGE_TONE: Record<RentalCharge['status'], string> = {
  proposed: 'badge-waiting',
  accepted: 'badge-neutral',
  disputed: 'badge-danger',
  waived: 'badge-success',
  resolved: 'badge-success',
};

export function RentalSection({ booking, onChange }: { booking: Booking; onChange: () => void }) {
  const { t } = useTranslation();
  const [rental, setRental] = useState<RentalView | null>(null);
  const [disputing, setDisputing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .get<RentalView>(`/v1/bookings/${booking.id}/rental`)
        .then(setRental)
        // A booking that is not a rental has no such view; that is not an error worth a banner.
        .catch(() => undefined),
    [booking.id]
  );

  useEffect(() => {
    let live = true;
    api
      .get<RentalView>(`/v1/bookings/${booking.id}/rental`)
      .then((r) => live && setRental(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [booking.id]);

  if (!rental) return null;
  const step = STEPS.indexOf(booking.stage as (typeof STEPS)[number]);

  async function answer(charge: RentalCharge, decision: 'accept' | 'dispute') {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/v1/bookings/${booking.id}/charges/${charge.id}`, {
        decision,
        ...(decision === 'dispute' ? { note: reason.trim() } : {}),
      });
      setDisputing(null);
      setReason('');
      await load();
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** The deposit and the balance use the same routes as the advance, with `?part=`. */
  async function pay(part: 'deposit' | 'balance') {
    setBusy(true);
    setError(null);
    try {
      if (paymentsMode === 'dev') {
        await api.post(`/v1/bookings/${booking.id}/pay/dev?part=${part}`);
      } else {
        const order = await api.post<PaymentOrder>(`/v1/bookings/${booking.id}/pay?part=${part}`);
        const user = readUser();
        const result = await payWithRazorpay({ order, description: booking.item.title, prefill: { name: user?.name, contact: user?.phone } });
        await api.post(`/v1/bookings/${booking.id}/pay/verify`, result);
      }
      await load();
      onChange();
    } catch (e) {
      if (!(e instanceof PaymentCancelled)) setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const depositDue = rental.deposit.requiredPaise - rental.deposit.paidPaise;

  return (
    <section className="card stack" aria-labelledby="rental-heading">
      <div className="spread">
        <h2 id="rental-heading">{t('rent.items')}</h2>
        <span className="badge badge-neutral">{t(`stage.${booking.stage}` as 'stage.confirmed')}</span>
      </div>
      <p className="small">{t('rent.window', { from: formatDateTime(rental.startsAt), until: formatDateTime(rental.returnDueAt ?? rental.endsAt) })}</p>

      {step >= 0 && (
        <ol className="row" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.25rem' }} aria-label={t(`stage.${booking.stage}` as 'stage.confirmed')}>
          {STEPS.map((s, i) => (
            <li
              key={s}
              style={{ flex: 1, height: '0.25rem', borderRadius: '999px', background: i <= step ? 'var(--accent, currentColor)' : 'var(--line, #ddd)' }}
            />
          ))}
        </ol>
      )}

      {error && (
        <p className="notice notice-error small" role="alert">
          {error}
        </p>
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.5rem' }}>
        {rental.lines.map((l) => (
          <li key={l.id} className="stack" style={{ gap: '0.125rem' }}>
            <div className="spread">
              <span>
                {l.item.name} × {l.qty}
              </span>
              <span className="price">{rupees(l.amountPaise)}</span>
            </div>
            {l.deliveredQty > 0 && (
              <span className="tiny muted">
                {t('rent.lineCounts', { delivered: l.deliveredQty, back: l.returnedQty, damaged: l.damagedQty, missing: l.missingQty })}
              </span>
            )}
          </li>
        ))}
      </ul>

      <hr className="rule" />

      <h3>{t('rent.deposit')}</h3>
      {rental.deposit.requiredPaise === 0 ? (
        <p className="small muted">{t('rent.noDeposit')}</p>
      ) : (
        <>
          <div className="spread small">
            <span>{t('rent.depositPaidLine')}</span>
            <span className="price">{rupees(rental.deposit.paidPaise)}</span>
          </div>
          {rental.deposit.keptPaise > 0 && (
            <div className="spread small">
              <span>{t('rent.depositKept')}</span>
              <span className="price">{rupees(rental.deposit.keptPaise)}</span>
            </div>
          )}
          {depositDue > 0 && (
            <>
              <p className="tiny muted">{t('rent.depositHint')}</p>
              <button className="btn btn-block" type="button" disabled={busy} onClick={() => void pay('deposit')}>
                {t('rent.payDeposit', { amount: rupees(depositDue) })}
              </button>
            </>
          )}
        </>
      )}

      {rental.dueToVendorPaise > 0 && <p className="notice notice-warning small">{t('rent.dueToVendor', { amount: rupees(rental.dueToVendorPaise) })}</p>}
      {rental.balanceDuePaise > 0 && (
        <button className="btn btn-block" type="button" disabled={busy} onClick={() => void pay('balance')}>
          {t('rent.payBalance', { amount: rupees(rental.balanceDuePaise) })}
        </button>
      )}

      {rental.charges.length > 0 && (
        <>
          <hr className="rule" />
          <h3>{t('rent.charges')}</h3>
          {rental.charges.map((ch) => (
            <div key={ch.id} className="stack" style={{ gap: '0.25rem' }}>
              <div className="spread">
                <span>{ch.description}</span>
                <span className="price">{rupees(ch.amountPaise)}</span>
              </div>
              <div className="spread">
                <span className={`badge ${CHARGE_TONE[ch.status] ?? 'badge-neutral'}`}>{t(`rent.chargeStatus.${ch.status}` as 'rent.chargeStatus.proposed')}</span>
                {ch.status === 'proposed' && <span className="tiny muted">{t('rent.replyBy', { time: formatDateTime(ch.replyBy) })}</span>}
              </div>
              {ch.decisionNote && <p className="tiny muted">{ch.decisionNote}</p>}

              {ch.status === 'proposed' &&
                (disputing === ch.id ? (
                  <div className="stack" style={{ gap: '0.25rem' }}>
                    <label className="field">
                      {t('rent.disputeReason')}
                      <input type="text" maxLength={300} placeholder={t('rent.disputePlaceholder')} value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <div className="row" style={{ gap: '0.5rem' }}>
                      <button className="btn btn-small" type="button" disabled={busy || reason.trim().length < 3} onClick={() => void answer(ch, 'dispute')}>
                        {t('rent.sendDispute')}
                      </button>
                      <button className="chip" type="button" onClick={() => setDisputing(null)}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="row" style={{ gap: '0.5rem' }}>
                    <button className="btn btn-small" type="button" disabled={busy} onClick={() => void answer(ch, 'accept')}>
                      {t('rent.accept')}
                    </button>
                    <button className="btn btn-danger btn-small" type="button" disabled={busy} onClick={() => setDisputing(ch.id)}>
                      {t('rent.dispute')}
                    </button>
                  </div>
                ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
