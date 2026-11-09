'use client';

// Phone + OTP, the same login the apps use (`app: 'customer'`), so one person has one account
// whichever way they come in. The code is verified by /auth/login on the Next server, which keeps
// the tokens in httpOnly cookies — this page never holds one.
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { maskedPhone, tenDigits } from '@eventseva/app-shared';
import { api, errorMessage } from '@/lib/api';
import { safeNext } from '@/lib/next-url';
import { useHydrated } from '@/lib/use-user';

export function LoginView() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));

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

  // Moving to the code step puts the cursor in the code box, so a keyboard user carries straight on.
  useEffect(() => {
    if (sentTo) codeBox.current?.focus();
  }, [sentTo]);

  async function send(digits: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.sendOtp(`+91${digits}`);
      setSentTo(digits);
      setResendIn(res.resendAfterSec);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function onPhoneSubmit(e: React.FormEvent) {
    e.preventDefault();
    const digits = tenDigits(phone);
    if (!digits) return setError(t('login.invalidPhone'));
    void send(digits);
  }

  async function onCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!sentTo) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: `+91${sentTo}`, code }),
      });
      const body = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
      if (!res.ok) throw new Error(body?.error?.message ?? t('common.errorBody'));
      // Replace, not push: the back button must not return to a login form that is already done.
      router.replace(next);
      // The header and any page reading the session cookie are server-rendered, so they need this.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.errorBody'));
      setBusy(false);
    }
  }

  return (
    <div className="page page-narrow">
      <div className="card stack">
        <h1>{t('web.signIn.heading')}</h1>
        {params.get('reason') === 'expired' && <p className="notice notice-warning">{t('web.signIn.expired')}</p>}

        {!sentTo ? (
          <form className="stack" onSubmit={onPhoneSubmit} noValidate>
            <p className="muted small">{t('web.signIn.why')}</p>
            <label className="field">
              {t('login.mobile')}
              <input
                type="tel"
                name="phone"
                inputMode="numeric"
                autoComplete="tel"
                autoFocus
                placeholder={t('login.placeholder')}
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  // Typing is how someone fixes the thing they were just told about, so the
                  // message goes as soon as the number becomes valid rather than on the next blur.
                  if (error && tenDigits(e.target.value)) setError(null);
                }}
                onBlur={(e) => {
                  // docs/UX.md §3: validate as the field is left, and again on submit. Only a
                  // field that was actually filled in — leaving an empty one is not a mistake yet.
                  if (e.target.value.trim() && !tenDigits(e.target.value)) setError(t('login.invalidPhone'));
                }}
                aria-describedby={error ? 'login-error' : undefined}
                aria-invalid={error ? true : undefined}
              />
            </label>
            {error && (
              <p className="notice notice-error" id="login-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn-block" type="submit" disabled={busy || !hydrated}>
              {busy ? t('common.loading') : t('login.sendOtp')}
            </button>
            <p className="tiny muted">{t('login.terms')}</p>
          </form>
        ) : (
          <form className="stack" onSubmit={onCodeSubmit} noValidate>
            <p className="small">{t('otp.sentTo', { phone: maskedPhone(sentTo) })}</p>
            <label className="field">
              {t('otp.inputLabel')}
              <input
                ref={codeBox}
                type="text"
                name="otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="\d{6}"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-describedby={error ? 'otp-error' : undefined}
                aria-invalid={error ? true : undefined}
              />
            </label>
            {error && (
              <p className="notice notice-error" id="otp-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn-block" type="submit" disabled={busy || !hydrated || code.length !== 6}>
              {busy ? t('common.loading') : t('otp.verify')}
            </button>
            <div className="spread small">
              <button type="button" className="chip" onClick={() => { setSentTo(null); setCode(''); setError(null); }}>
                {t('otp.change')}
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
      </div>
    </div>
  );
}
