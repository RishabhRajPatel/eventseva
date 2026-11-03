'use client';

// The vendor's log in. The same phone number and the same account as the Partner app — the API
// issues a token scoped to `partner`, and /auth/partner-login keeps it in its own httpOnly cookies
// so a vendor who also books things stays logged in on the customer side.
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { maskedPhone, tenDigits } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { useHydrated } from '@/lib/use-user';
import { safePartnerNext } from '@/lib/next-url';
import { partnerApi } from '@/lib/partner-api';

export function PartnerLoginView() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useSearchParams();
  const next = safePartnerNext(params.get('next'));

  const [phone, setPhone] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // Before hydration a click would submit the form natively — a reload that loses the number.
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const codeBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  useEffect(() => {
    if (sentTo) codeBox.current?.focus();
  }, [sentTo]);

  async function send(digits: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await partnerApi.sendOtp(`+91${digits}`);
      setSentTo(digits);
      setResendIn(res.resendAfterSec);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!sentTo) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/auth/partner-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: `+91${sentTo}`, code }),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
      if (!res.ok) throw new Error(body?.error?.message ?? t('errors.generic'));
      router.replace(next);
      // The shell is server-rendered from the cookie, so it needs this to see the new session.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errors.generic'));
      setBusy(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: '26rem' }}>
      <div className="card stack">
        <h1>{t('web.signIn.heading')}</h1>
        {params.get('reason') === 'expired' && <p className="notice notice-warning">{t('web.signIn.expired')}</p>}

        {!sentTo ? (
          <form
            className="stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              const digits = tenDigits(phone);
              if (!digits) return setError(t('login.invalidPhone'));
              void send(digits);
            }}
          >
            <p className="muted small">{t('web.signIn.why')}</p>
            <label className="field">
              {t('login.mobile')}
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                autoFocus
                placeholder={t('login.placeholder')}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                aria-describedby={error ? 'partner-login-error' : undefined}
                aria-invalid={error ? true : undefined}
              />
            </label>
            {error && (
              <p className="notice notice-error" id="partner-login-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn-block" type="submit" disabled={busy || !hydrated}>
              {busy ? t('common.loading') : t('login.sendOtp')}
            </button>
          </form>
        ) : (
          <form className="stack" noValidate onSubmit={verify}>
            <p className="small">{t('otp.sentTo', { phone: maskedPhone(sentTo) })}</p>
            <label className="field">
              {t('otp.codeLabel')}
              <input
                ref={codeBox}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="\d{6}"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-describedby={error ? 'partner-otp-error' : undefined}
                aria-invalid={error ? true : undefined}
              />
            </label>
            {error && (
              <p className="notice notice-error" id="partner-otp-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn-block" type="submit" disabled={busy || !hydrated || code.length !== 6}>
              {busy ? t('common.loading') : t('otp.verify')}
            </button>
            <div className="spread small">
              <button type="button" className="chip" onClick={() => { setSentTo(null); setCode(''); setError(null); }}>
                {t('otp.changeNumber')}
              </button>
              {resendIn > 0 ? (
                <span className="muted" aria-live="polite">
                  {t('otp.resendIn', { time: `${resendIn}s` })}
                </span>
              ) : (
                <button type="button" className="chip" disabled={busy} onClick={() => void send(sentTo)}>
                  {t('otp.resend')}
                </button>
              )}
            </div>
          </form>
        )}

        <p className="tiny muted">
          <Link href="/">{t('web.signIn.customerSite')}</Link>
        </p>
      </div>
    </div>
  );
}
