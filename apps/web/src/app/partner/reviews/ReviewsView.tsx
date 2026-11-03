'use client';

// What customers said, and the vendor's reply. A reply is public and goes under the review on the
// vendor's page, so it is worth writing carefully — which is why the form says so rather than
// posting on a single tap.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDay, type Review } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';

function ReplyForm({ review, onDone }: { review: Review; onDone: () => void }) {
  const { t } = useTranslation();
  const [reply, setReply] = useState(review.vendorReply ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        void partnerApi
          .post(`/v1/partner/reviews/${review.id}/reply`, { reply: reply.trim() })
          .then(onDone)
          .catch((err: unknown) => setError(errorMessage(err)))
          .finally(() => setBusy(false));
      }}
    >
      <label className="field">
        {t('reviews.yourReply')}
        <textarea maxLength={1000} placeholder={t('reviews.replyPlaceholder')} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      {error && (
        <p className="notice notice-error small" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn-small" type="submit" disabled={busy || reply.trim().length < 2}>
        {busy ? t('reviews.posting') : t('reviews.postReply')}
      </button>
    </form>
  );
}

export function ReviewsView() {
  const { t } = useTranslation();
  const { data, error, loading, reload } = usePartner<{ items: Review[] }>('/v1/partner/reviews');
  const [replyingTo, setReplyingTo] = useState<string | null>(null);

  const items = data?.items ?? [];

  return (
    <div className="page stack">
      <h1>{t('reviews.title')}</h1>

      {loading && <p className="muted">{t('common.loading')}</p>}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {!loading && items.length === 0 && (
        <div className="card stack">
          <h2>{t('reviews.emptyTitle')}</h2>
          <p className="muted">{t('reviews.emptyBody')}</p>
        </div>
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {items.map((r) => (
          <li key={r.id} className="card stack">
            <div className="spread">
              <strong>{r.customerName}</strong>
              <span className="small">
                <span aria-hidden="true">{'★'.repeat(r.rating)}</span>
                <span className="visually-hidden">{t('reviews.stars', { n: r.rating })}</span>
              </span>
            </div>
            {r.comment && <p className="small">{r.comment}</p>}
            <p className="tiny muted">{formatDay(r.createdAt.slice(0, 10))}</p>

            {r.vendorReply && replyingTo !== r.id && (
              <p className="small">
                <strong>{t('reviews.yourReply')}:</strong> {r.vendorReply}
              </p>
            )}

            {replyingTo === r.id ? (
              <ReplyForm
                review={r}
                onDone={() => {
                  setReplyingTo(null);
                  reload();
                }}
              />
            ) : (
              <button type="button" className="chip" onClick={() => setReplyingTo(r.id)}>
                {r.vendorReply ? t('reviews.editReply') : t('reviews.reply')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
