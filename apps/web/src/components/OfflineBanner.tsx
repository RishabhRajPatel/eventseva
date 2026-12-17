'use client';

// The slim banner docs/UX.md §5 asks for, and the reconnect behind it.
//
// `navigator.onLine` only says the machine has *a* network — a captive portal, a dead Wi-Fi router
// or an API that is down all report online. So coming back is confirmed by actually reaching the
// API's own health endpoint before the banner is taken away; until that answers, the banner says
// it is still trying rather than claiming the service is back.
//
// Nothing here retries anything on the user's behalf. A booking or a payment is not idempotent
// from the outside, and repeating one because a network came back is exactly how someone gets
// charged twice — the page offers a manual retry and the key stays with the request that owns it
// (packages/app-shared/src/idempotency.ts).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Status = 'online' | 'offline' | 'checking';

/** One cheap unauthenticated call. Through the proxy, so it needs no token and no CORS. */
async function apiReachable(probe: string, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(probe, { cache: 'no-store', signal });
    return res.ok;
  } catch {
    return false;
  }
}

export function OfflineBanner({ probe = '/api/health' }: { probe?: string } = {}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>('online');
  const abort = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  /** Confirms the API answers before saying we are back; otherwise keeps trying, backing off. */
  const confirm = useCallback(
    function run(attempt = 0) {
      stop();
      const controller = new AbortController();
      abort.current = controller;
      setStatus('checking');
      void apiReachable(probe, controller.signal).then((ok) => {
        if (controller.signal.aborted) return;
        if (ok) {
          setStatus('online');
          return;
        }
        // 2s, 4s, 8s … to 30s. The browser says it is online; the API disagrees.
        const wait = Math.min(30_000, 2000 * 2 ** attempt);
        timer.current = setTimeout(() => run(attempt + 1), wait);
      });
    },
    [stop, probe],
  );

  useEffect(() => {
    const offline = () => {
      stop();
      setStatus('offline');
    };
    const online = () => confirm();
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    // The page may have loaded while already offline.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) setStatus('offline');
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      stop();
    };
  }, [confirm, stop]);

  if (status === 'online') return null;

  return (
    <div className={`offline-banner${status === 'checking' ? ' offline-checking' : ''}`} role="status" aria-live="polite">
      <span aria-hidden="true">{status === 'checking' ? '🔄' : '📡'}</span>
      <span className="grow">{status === 'checking' ? t('offline.back') : t('offline.banner')}</span>
      {status === 'offline' ? (
        <button type="button" className="btn btn-secondary btn-small" onClick={() => confirm()}>
          {t('offline.retry')}
        </button>
      ) : null}
    </div>
  );
}
