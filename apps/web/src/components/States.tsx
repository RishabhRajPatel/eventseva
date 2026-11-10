'use client';

// Loading, empty, offline and error states for the website — the same four the apps have in
// apps/customer/src/components/States.tsx, with the same prop names and the same strings, so a
// customer meets the same words and the same shape in a browser as on their phone.
//
// Drawn from design/Empty.dc.html and design/Offline.dc.html: a tinted circle holding one glyph, a
// heading, one sentence, and the action that gets the person out of the state. docs/UX.md §5.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, errorText } from '@eventseva/app-shared';

/** A network failure, as opposed to the server answering with a problem. */
export const isOffline = (e: unknown) => e instanceof ApiError && e.code === 'NETWORK';

/** Errors where trying the same thing again cannot help (UX.md §5: no Retry that cannot work). */
const NO_RETRY = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'PARTNER_APP_ONLY']);
export const canRetry = (e: unknown) => !(e instanceof ApiError) || (!NO_RETRY.has(e.code) && !(e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 409 && e.status !== 429));

export interface EmptyStateProps {
  /** One glyph. Decorative — the title carries the meaning. */
  icon?: string;
  title: string;
  body?: string;
  actions?: ReactNode;
  tone?: 'lavender' | 'peach';
  /** For a section inside a page (no reviews yet, nothing in this filter) rather than a whole screen. */
  compact?: boolean;
}

export function EmptyState({ icon = '🔍', title, body, actions, tone = 'lavender', compact }: EmptyStateProps) {
  return (
    <div className={`state${compact ? ' state-compact' : ''}`}>
      <span className={`state-icon state-${tone}`} aria-hidden="true">
        {icon}
      </span>
      {compact ? <strong className="state-title">{title}</strong> : <h2 className="state-title">{title}</h2>}
      {body ? <p className="state-body">{body}</p> : null}
      {actions ? <div className="state-actions">{actions}</div> : null}
    </div>
  );
}

export function OfflineState({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon="📡"
      tone="peach"
      title={t('offline.title')}
      body={t('offline.body')}
      actions={
        onRetry ? (
          <button type="button" className="btn" onClick={onRetry}>
            {t('offline.retry')}
          </button>
        ) : null
      }
    />
  );
}

/**
 * The offline board for a network failure; otherwise the translated sentence for that error, and a
 * Retry only where retrying could actually change the answer.
 */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  if (isOffline(error)) return <OfflineState onRetry={onRetry} />;
  return (
    <EmptyState
      icon="⚠️"
      tone="peach"
      title={t('common.errorTitle')}
      body={errorText(t, error)}
      actions={
        onRetry && canRetry(error) ? (
          <button type="button" className="btn" onClick={onRetry}>
            {t('offline.retry')}
          </button>
        ) : null
      }
    />
  );
}

/**
 * A block standing in for content that has not arrived. Sized by the caller to match what will
 * replace it, so nothing moves when it does (UX.md §5: skeletons shaped like the content).
 */
export function Skeleton({ width = '100%', height = '1rem', radius }: { width?: string; height?: string; radius?: string }) {
  return <span className="skeleton" style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

/** A card-shaped placeholder: picture, two lines, a price row. Matches `.card` in a `.grid`. */
export function CardSkeleton() {
  return (
    <div className="card stack" aria-hidden="true">
      <Skeleton height="10rem" radius="0" />
      <Skeleton width="70%" height="1.125rem" />
      <Skeleton width="45%" />
      <Skeleton width="30%" />
    </div>
  );
}

/** `count` card placeholders in the page's own grid. */
export function GridSkeleton({ count = 6, label }: { count?: number; label?: string }) {
  const { t } = useTranslation();
  return (
    <div className="grid" role="status" aria-busy="true" aria-label={label ?? t('common.loading')}>
      {Array.from({ length: count }, (_, i) => (
        <CardSkeleton key={i} />
      ))}
    </div>
  );
}

/**
 * A form that has not arrived yet: label-and-field pairs in the shape of the real thing.
 *
 * The bank, business and document screens used to show a bare "Loading…" line, which on a slow
 * connection reads as an empty page with a word on it. The fields themselves are the better
 * promise — the vendor can see what is about to be there.
 */
export function FormSkeleton({ fields = 4 }: { fields?: number }) {
  const { t } = useTranslation();
  return (
    <div className="stack" role="status" aria-busy="true" aria-label={t('common.loading')}>
      {Array.from({ length: fields }, (_, i) => (
        <span key={i} className="stack" style={{ gap: '0.375rem' }}>
          <Skeleton width="30%" height="0.75rem" />
          <Skeleton height="2.75rem" radius="var(--radius)" />
        </span>
      ))}
      <Skeleton width="9rem" height="2.75rem" radius="var(--radius)" />
    </div>
  );
}

/** Rows for a table or a list. */
export function RowsSkeleton({ count = 5 }: { count?: number }) {
  const { t } = useTranslation();
  return (
    <div className="stack" role="status" aria-busy="true" aria-label={t('common.loading')}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card-flat row" style={{ gap: '0.75rem' }}>
          <Skeleton width="3rem" height="3rem" radius="var(--radius)" />
          <span className="grow stack" style={{ gap: '0.375rem' }}>
            <Skeleton width="55%" />
            <Skeleton width="35%" height="0.75rem" />
          </span>
        </div>
      ))}
    </div>
  );
}
