'use client';

// Where payouts go. The account number is encrypted at rest and only ever comes back as its last
// four digits — including to this page, which is why editing means typing the whole number again
// rather than correcting what is shown.
//
// Saving sends it back for checking, so the form says so before the vendor commits.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormSkeleton } from '@/components/States';
import { errorText } from '@eventseva/app-shared';
import type { BankAccount } from '@eventseva/app-shared';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';

const TONE: Record<string, string> = { verified: 'badge-success', pending: 'badge-waiting', rejected: 'badge-danger' };
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export function BankView() {
  const { t } = useTranslation();
  const { data, error, loading, reload } = usePartner<{ account: BankAccount | null }>('/v1/partner/bank-account');

  const [holderName, setHolderName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [upiId, setUpiId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const account = data?.account ?? null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    if (accountNumber !== confirm) return setProblem(t('bank.errors.mismatch'));
    if (!/^\d{9,18}$/.test(accountNumber)) return setProblem(t('bank.errors.account'));
    if (!IFSC.test(ifsc.toUpperCase())) return setProblem(t('bank.errors.ifsc'));

    setBusy(true);
    try {
      await partnerApi.put('/v1/partner/bank-account', {
        holderName: holderName.trim(),
        accountNumber,
        ifsc: ifsc.toUpperCase(),
        upiId: upiId.trim() || undefined,
      });
      setSaved(true);
      setAccountNumber('');
      setConfirm('');
      reload();
    } catch (err) {
      setProblem(errorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page page-form stack">
      <h1>{t('bank.title')}</h1>
      <p className="muted small">{t('bank.note')}</p>

      {loading && <FormSkeleton fields={4} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      {account && (
        <section className="card stack">
          <div className="spread">
            <strong>{account.holderName}</strong>
            <span className={`badge ${TONE[account.status] ?? 'badge-neutral'}`}>{t(`bank.status.${account.status}` as 'bank.status.pending')}</span>
          </div>
          <p className="small muted">
            XXXXXX{account.accountLast4} · {account.ifsc}
            {account.upiId ? ` · ${account.upiId}` : ''}
          </p>
          {account.rejectReason && <p className="tiny" style={{ color: 'var(--danger)' }}>{account.rejectReason}</p>}
        </section>
      )}

      <form className="card stack" onSubmit={save}>
        <h2>{account ? t('common.change') : t('bank.add')}</h2>
        {account && <p className="tiny muted">{t('bank.replacing', { account: `XXXXXX${account.accountLast4}` })}</p>}

        <label className="field">
          {t('bank.holderName')}
          <input type="text" required maxLength={80} value={holderName} onChange={(e) => setHolderName(e.target.value)} />
          <span className="help">{t('bank.holderHint')}</span>
        </label>
        <label className="field">
          {t('bank.accountNumber')}
          <input
            type="text"
            inputMode="numeric"
            required
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 18))}
          />
        </label>
        <label className="field">
          {t('bank.confirmAccount')}
          {/* Typed twice because a wrong digit sends someone else the money and nothing here can
              check it against the bank. */}
          <input
            type="text"
            inputMode="numeric"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value.replace(/\D/g, '').slice(0, 18))}
          />
        </label>
        <label className="field">
          {t('bank.ifsc')}
          <input type="text" required maxLength={11} value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase().slice(0, 11))} />
          <span className="help">{t('bank.ifscHint')}</span>
        </label>
        <label className="field">
          {t('bank.upi')}
          <input type="text" maxLength={80} value={upiId} onChange={(e) => setUpiId(e.target.value)} />
        </label>

        <p className="tiny muted">{t('bank.security')}</p>
        {problem && (
          <p className="notice notice-error" role="alert">
            {problem}
          </p>
        )}
        {saved && <p className="small" style={{ color: 'var(--success-ink)' }}>{t('bank.status.pending')}</p>}

        <button className="btn" type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('bank.save')}
        </button>
      </form>
    </div>
  );
}
