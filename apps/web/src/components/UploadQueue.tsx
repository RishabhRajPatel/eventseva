'use client';
// What the files being uploaded look like (docs/UX.md §6): one line each, with its name, how far
// it has got as a percentage, and a Cancel while it is going — then done, or a reason and Try again.
//
// The strings live under a prefix because the two sides of the site load different bundles: the
// dashboard uses the Partner app's `upload.*`, so a vendor reads the same words in a browser as on
// their phone, and the customer site has its own shorter set under `web.upload.*`.
import { useTranslation } from 'react-i18next';
import type { UploadItem } from '@/lib/use-uploads';

export interface UploadQueueProps {
  items: UploadItem[];
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  /** Turns the item's error into a sentence. Never show a raw code (§5). */
  reason: (error: unknown) => string;
  prefix?: 'upload' | 'web.upload';
}

const percent = (fraction: number) => Math.round(fraction * 100);

export function UploadQueue({ items, onCancel, onRetry, onDismiss, reason, prefix = 'upload' }: UploadQueueProps) {
  const { t } = useTranslation();
  if (!items.length) return null;
  // The prefix is one of two literals; i18next's key typing cannot follow that, so it is asserted.
  const text = (key: string, vars?: Record<string, unknown>) => t(`${prefix}.${key}` as 'upload.cancel', vars);

  return (
    <ul className="uploads" aria-label={text('title')}>
      {items.map((item) => {
        const running = item.state === 'waiting' || item.state === 'uploading';
        const value = item.state === 'done' ? 100 : percent(item.progress);
        return (
          <li key={item.id} className="upload-row">
            <div className="upload-head">
              <span className="upload-name" title={item.name}>
                {item.name}
              </span>
              <span className={`badge ${item.state === 'done' ? 'badge-success' : item.state === 'failed' ? 'badge-danger' : 'badge-neutral'}`}>
                {item.state === 'uploading'
                  ? text('percent', { n: value })
                  : item.state === 'waiting'
                    ? text('waiting')
                    : item.state === 'done'
                      ? text('done')
                      : item.state === 'cancelled'
                        ? text('cancelled')
                        : text('failed')}
              </span>
            </div>

            {running ? (
              <progress className="upload-bar" max={100} value={item.state === 'uploading' ? value : undefined} aria-label={text('percent', { n: value })} />
            ) : null}

            {item.state === 'failed' ? <p className="tiny upload-why">{reason(item.error)}</p> : null}

            <div className="upload-actions">
              {running ? (
                <button type="button" className="btn btn-secondary btn-small" onClick={() => onCancel(item.id)}>
                  {text('cancel')}
                </button>
              ) : null}
              {item.state === 'failed' ? (
                <button type="button" className="btn btn-secondary btn-small" onClick={() => onRetry(item.id)}>
                  {text('retry')}
                </button>
              ) : null}
              {!running ? (
                <button type="button" className="btn btn-secondary btn-small" onClick={() => onDismiss(item.id)}>
                  {text('remove')}
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
