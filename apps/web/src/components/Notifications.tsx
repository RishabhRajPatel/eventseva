'use client';

// The notification feed, for whichever side is asking. `/v1/notifications` is one route for both
// audiences — the server answers with the rows belonging to whoever's token the proxy attached —
// so this is a single component with the two things that differ passed in: which client to call,
// and where a notification leads on this side of the site.
//
// This is the *feed*, not push. A phone also receives these through FCM; a browser would need Web
// Push, a service worker and keys the API does not issue, so the website reads the same list the
// apps read instead of inventing a second delivery channel.
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, type ApiClient, type AppNotification } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';

interface Feed {
  items: AppNotification[];
  hasMore: boolean;
  unreadCount: number;
}

export interface NotificationSide {
  client: Pick<ApiClient, 'get' | 'post'>;
  /** Where this notification leads, or null when there is nothing to open. */
  target: (n: AppNotification) => string | null;
}

export function NotificationFeed({ side }: { side: NotificationSide }) {
  const { t } = useTranslation();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => side.client.get<Feed>('/v1/notifications').then(setFeed), [side]);

  useEffect(() => {
    let live = true;
    side.client
      .get<Feed>('/v1/notifications')
      .then((r) => live && setFeed(r))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [side]);

  async function markRead(ids?: number[]) {
    setBusy(true);
    try {
      await side.client.post('/v1/notifications/read', ids ? { ids } : {});
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <p className="notice notice-error" role="alert">
        {error}
      </p>
    );
  }
  if (!feed) return <p className="muted">{t('common.loading')}</p>;
  if (!feed.items.length) {
    return (
      <div className="card stack">
        <h2>{t('notifications.emptyTitle')}</h2>
        <p className="muted small">{t('notifications.emptyBody')}</p>
      </div>
    );
  }

  return (
    <>
      {feed.unreadCount > 0 && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="chip" disabled={busy} onClick={() => void markRead()}>
            {t('notifications.markAll')}
          </button>
        </div>
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {feed.items.map((n) => {
          const href = side.target(n);
          const inside = (
            <>
              <div className="spread">
                <strong>{n.title}</strong>
                {!n.readAt && <span className="badge badge-waiting">{t('notifications.new')}</span>}
              </div>
              {n.body && <span className="small muted">{n.body}</span>}
              <span className="tiny muted">{formatDateTime(n.createdAt)}</span>
            </>
          );
          // Opening one marks it read, as in the apps. One with nowhere to go is still a row.
          return (
            <li key={n.id}>
              {href ? (
                <Link className="card stack" style={{ gap: '0.25rem' }} href={href} onClick={() => !n.readAt && void markRead([n.id])}>
                  {inside}
                </Link>
              ) : (
                <div className="card stack" style={{ gap: '0.25rem' }}>
                  {inside}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
