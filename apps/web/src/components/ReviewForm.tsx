'use client';

// Reviewing a vendor once the event is over. The API only allows it on a completed booking, and
// only once; the page just asks and shows what it says.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '@eventseva/app-shared';
import { api } from '@/lib/api';

export function ReviewForm({ bookingId, vendorName, onDone }: { bookingId: string; vendorName: string; onDone: () => void }) {
  const { t } = useTranslation();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/v1/bookings/${bookingId}/review`, { rating, comment: comment.trim() || undefined });
      onDone();
    } catch (err) {
      setError(errorText(t, err));
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={send}>
      <h2>{t('review.title', { name: vendorName })}</h2>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field">{t('review.rating')}</legend>
        <div className="chips" role="radiogroup" aria-label={t('review.rating')}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              // `.selected` rather than aria-pressed: a radio is announced by aria-checked, and
              // having both would say it twice.
              className={`chip${rating === n ? ' selected' : ''}`}
              onClick={() => setRating(n)}
            >
              {/* The stars are decorative; the count beside them is what is read out. */}
              <span aria-hidden="true">{'★'.repeat(n)}</span>
              <span className="visually-hidden">{t('review.stars', { count: n })}</span>
            </button>
          ))}
        </div>
        {!rating && <p className="tiny muted">{t('review.pickStars')}</p>}
      </fieldset>
      <label className="field">
        {t('review.comment')}
        <textarea maxLength={1000} placeholder={t('review.commentPlaceholder')} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      {error && (
        <p className="notice notice-error small" role="alert">
          {error}
        </p>
      )}
      <button className="btn" type="submit" disabled={busy || rating < 1}>
        {busy ? t('common.saving') : t('review.submit')}
      </button>
    </form>
  );
}
