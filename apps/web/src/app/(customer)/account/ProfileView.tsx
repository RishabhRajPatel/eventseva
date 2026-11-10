'use client';

// The customer's own details. Saving the language here changes it for the app too — it is one
// account, and `PATCH /v1/me` is the same route the app's profile screen uses.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormSkeleton } from '@/components/States';
import { errorText, formatPhone, type Me } from '@eventseva/app-shared';
import { LANGUAGES, type Language } from '@eventseva/core';
import { api, logout } from '@/lib/api';
import { rememberLanguage } from '@/i18n';
import { useLoggedIn } from '@/lib/use-user';

export function ProfileView() {
  const { t } = useTranslation();
  const loggedIn = useLoggedIn();

  const [me, setMe] = useState<Me | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loggedIn) return;
    let live = true;
    void (async () => {
      try {
        const profile = await api.get<Me>('/v1/me');
        if (live) {
          setMe(profile);
          setName(profile.name ?? '');
        }
      } catch (e) {
        if (live) setError(errorText(t, e));
      }
    })();
    return () => {
      live = false;
    };
  }, [loggedIn, t]);

  async function save(patch: { name?: string; language?: Language }) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.patch<Me>('/v1/me', patch);
      setMe(updated);
      setSaved(true);
      // The header, the footer and everything the server rendered are in the old language, so a
      // changed language needs the page again rather than only this component.
      if (patch.language && patch.language !== me?.language) {
        rememberLanguage(patch.language);
        window.location.reload();
      }
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  if (loggedIn === false) {
    return (
      <div className="page">
        <div className="card stack">
          <h1>{t('web.account.title')}</h1>
          <Link className="btn" href="/login?next=%2Faccount">
            {t('web.nav.login')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="page page-form stack">
      <h1>{t('web.account.title')}</h1>

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {!me && !error && <FormSkeleton fields={3} />}

      {me && (
        <>
          <section className="card stack">
            <h2>{t('web.account.profile')}</h2>
            <p className="small muted">{formatPhone(me.phone)}</p>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ name: name.trim() });
              }}
            >
              <label className="field">
                {t('web.account.yourName')}
                <input type="text" maxLength={60} value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} />
              </label>
              <button className="btn" type="submit" disabled={busy || name.trim() === (me.name ?? '')}>
                {busy ? t('common.saving') : t('common.save')}
              </button>
              {saved && <p className="small" style={{ color: 'var(--success-ink)' }}>{t('web.account.savedChanges')}</p>}
            </form>
          </section>

          <section className="card stack">
            <h2>{t('web.account.language')}</h2>
            <div className="chips">
              {LANGUAGES.map((lang) => (
                <button key={lang} type="button" className="chip" aria-pressed={me.language === lang} disabled={busy} onClick={() => void save({ language: lang })}>
                  {lang === 'hi' ? 'हिन्दी' : 'English'}
                </button>
              ))}
            </div>
          </section>

          <nav className="card stack" aria-label={t('web.account.title')}>
            <Link href="/account/bookings">{t('web.account.bookings')}</Link>
            <Link href="/account/messages">{t('web.account.messages')}</Link>
            <Link href="/account/notifications">{t('web.account.notifications')}</Link>
            <Link href="/help">{t('web.footer.support')}</Link>
            {/* The header drops this on a phone, so it has to be reachable here. */}
            <button className="btn btn-danger" type="button" onClick={() => void logout()}>
              {t('web.nav.logout')}
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
