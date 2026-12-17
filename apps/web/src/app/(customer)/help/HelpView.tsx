'use client';

// Help, and a way to raise a complaint. Logged-in customers post to the same `/v1/complaints` the
// app uses, so a ticket raised here appears in the same queue the support team already works from.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '@eventseva/app-shared';
import { api, supportEmail } from '@/lib/api';
import { useLoggedIn } from '@/lib/use-user';

export function HelpView() {
  const { t } = useTranslation();
  const loggedIn = useLoggedIn();

  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setState('sending');
    setError(null);
    try {
      await api.post('/v1/complaints', { subject: subject.trim(), details: details.trim() });
      setState('sent');
      setSubject('');
      setDetails('');
    } catch (err) {
      setError(errorText(t, err));
      setState('idle');
    }
  }

  return (
    <div className="page page-read stack">
      <h1>{t('help.title')}</h1>

      <section className="card stack">
        <h2>{t('cancel.policy')}</h2>
        <p className="small">{t('book.noPaymentNow')}</p>
        <p className="small">{t('payment.policy')}</p>
      </section>

      <section className="card stack">
        <h2>{t('help.yours')}</h2>
        <p className="small">{t('help.intro')}</p>
        <p className="small">
          <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
        </p>

        {loggedIn ? (
          <form className="stack" onSubmit={send}>
            {state === 'sent' && <p className="notice notice-info small">{t('help.sent')}</p>}
            <label className="field">
              {t('help.subject')}
              <input type="text" required maxLength={120} placeholder={t('help.subjectPlaceholder')} value={subject} onChange={(e) => setSubject(e.target.value)} />
            </label>
            <label className="field">
              {t('help.details')}
              <textarea required maxLength={2000} placeholder={t('help.detailsPlaceholder')} value={details} onChange={(e) => setDetails(e.target.value)} />
            </label>
            {error && (
              <p className="notice notice-error small" role="alert">
                {error}
              </p>
            )}
            <button className="btn" type="submit" disabled={state === 'sending' || !subject.trim() || !details.trim()}>
              {state === 'sending' ? t('help.sending') : t('help.send')}
            </button>
          </form>
        ) : (
          <p className="small muted">{t('web.account.notLoggedIn')}</p>
        )}
      </section>
    </div>
  );
}
