'use client';

// The vendor's gallery. A photo is uploaded straight to the store with a signature from the API,
// then registered — so what the API saves is only ever something it signed for this vendor.
//
// Every new photo waits for EventSeva to review it; customers see approved ones. The first photo
// becomes the cover, and the vendor can move the cover afterwards. This is also the last thing
// standing between a new vendor and being submitted for verification, which is why it is here.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, GridSkeleton } from '@/components/States';
import { errorText } from '@eventseva/app-shared';
import type { Media } from '@eventseva/app-shared';
import { Photo } from '@/components/Photo';
import { partnerApi } from '@/lib/partner-api';
import { UploadError, uploadForVendor } from '@/lib/upload';
import { usePartner } from '@/lib/use-partner';
import { useUploads } from '@/lib/use-uploads';
import { UploadQueue } from '@/components/UploadQueue';

const TONE: Record<string, string> = { approved: 'badge-success', pending: 'badge-waiting', rejected: 'badge-danger' };

interface Gallery {
  items: Media[];
  limits: { photos: number; videos: number };
}

export function PhotosView() {
  const { t } = useTranslation();
  const { data, error, loading, reload } = usePartner<Gallery>('/v1/partner/media');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const photos = (data?.items ?? []).filter((m) => m.type === 'photo');
  const full = !!data && photos.length >= data.limits.photos;

  /** Each file uploads on its own, two at a time, and can be cancelled on its own (UX.md §6). */
  const uploads = useUploads(async (file, opts) => {
    const up = await uploadForVendor(file, 'photo', opts);
    await partnerApi.post('/v1/partner/media', {
      publicId: up.publicId,
      version: up.version,
      signature: up.signature,
      type: 'photo',
      width: up.width,
      height: up.height,
      bytes: up.bytes,
      etag: up.etag,
    });
  }, reload);

  const reason = (e: unknown) => (e instanceof UploadError ? t(e.code === 'SIZE_UNKNOWN' ? 'upload.sizeUnknown' : e.code === 'EMPTY_FILE' ? 'upload.empty' : 'upload.failed') : errorText(t, e));

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setProblem(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page stack">
      <h1>{t('photos.title')}</h1>
      <p className="muted small">{t('photos.reviewNote')}</p>

      <label className="field" style={{ maxWidth: '26rem' }}>
        {t('photos.add')}
        <input
          type="file"
          accept="image/*"
          multiple
          disabled={busy || full}
          onChange={(e) => {
            uploads.add(e.target.files);
            // Clearing it lets the same file be chosen again, and stops one choice queueing twice.
            e.target.value = '';
          }}
        />
        <span className="help">
          {data ? t('photos.limits', { photos: photos.length, maxPhotos: data.limits.photos, videos: 0, maxVideos: data.limits.videos }) : ''}
          {full ? ` · ${t('photos.limitTitle')}` : ''}
        </span>
      </label>

      <UploadQueue items={uploads.items} onCancel={uploads.cancel} onRetry={uploads.retry} onDismiss={uploads.dismiss} reason={reason} />
      {(problem ?? error) && (
        <p className="notice notice-error" role="alert">
          {problem ?? error}
        </p>
      )}
      {loading && <GridSkeleton count={6} label={t('photos.title')} />}

      {photos.length === 0 && !loading && <EmptyState icon="🖼️" compact title={t('photos.noCover')} />}

      <ul className="grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {photos.map((m) => (
          <li key={m.id} className="card stack">
            <Photo media={m} alt={m.isCover ? t('photos.cover') : t('photos.title')} width={320} height={240} />
            <div className="spread">
              <span className={`badge ${TONE[m.status ?? 'pending'] ?? 'badge-neutral'}`}>
                {t(`photos.status.${m.status ?? 'pending'}` as 'photos.status.pending')}
              </span>
              {m.isCover && <span className="badge badge-neutral">{t('photos.cover')}</span>}
            </div>
            {m.rejectReason && <p className="tiny" style={{ color: 'var(--danger)' }}>{m.rejectReason}</p>}
            <div className="row">
              {!m.isCover && m.status === 'approved' && (
                <button type="button" className="chip" disabled={busy} onClick={() => void act(() => partnerApi.post(`/v1/partner/media/${m.id}/cover`))}>
                  {t('photos.cover')}
                </button>
              )}
              <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void act(() => partnerApi.delete(`/v1/partner/media/${m.id}`))}>
                {t('common.delete')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
