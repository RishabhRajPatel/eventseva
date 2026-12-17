'use client';

// KYC. These go up as *private* files — the signature the API hands out marks them so — and only
// the EventSeva verification team can open them, through a link that expires. Customers never see
// them, and neither does this page: once uploaded, all it shows is the status.
//
// Of the Aadhaar only the last four digits are ever sent or stored; the API refuses the document
// without them, which is why the field is here rather than optional.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormSkeleton } from '@/components/States';
import { errorText } from '@eventseva/app-shared';
import type { DocType, VendorDocument } from '@eventseva/app-shared';
import { partnerApi } from '@/lib/partner-api';
import { UploadError, uploadForVendor } from '@/lib/upload';
import { useUploads } from '@/lib/use-uploads';
import { UploadQueue } from '@/components/UploadQueue';
import { usePartner } from '@/lib/use-partner';

const TYPES: { type: DocType; required: boolean }[] = [
  { type: 'aadhaar', required: true },
  { type: 'pan', required: true },
  { type: 'gst', required: false },
  { type: 'shop_photo', required: false },
];

const TONE: Record<string, string> = { approved: 'badge-success', pending: 'badge-waiting', rejected: 'badge-danger' };

export function DocumentsView() {
  const { t } = useTranslation();
  const { data, error, loading, reload } = usePartner<{ items: VendorDocument[] }>('/v1/partner/documents');
  const [last4, setLast4] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const have = (type: DocType) => data?.items.find((d) => d.docType === type);

  async function upload(type: DocType, file: File | undefined) {
    if (!file) return;
    if (type === 'aadhaar' && !/^\d{4}$/.test(last4)) {
      setProblem(t('docs.last4Error'));
      return;
    }
    setProblem(null);
    uploads.add([file], { type, last4 });
  }

  /** Each document uploads on its own, with its own progress and cancel (UX.md §6). */
  const uploads = useUploads<{ type: DocType; last4: string }>(async (file, opts, ctx) => {
    const up = await uploadForVendor(file, 'document', opts);
    await partnerApi.post('/v1/partner/documents', {
      publicId: up.publicId,
      version: up.version,
      signature: up.signature,
      docType: ctx.type,
      format: up.format,
      ...(ctx.type === 'aadhaar' ? { last4: ctx.last4 } : {}),
    });
  }, reload);

  const reason = (e: unknown) => (e instanceof UploadError ? t(e.code === 'SIZE_UNKNOWN' ? 'upload.sizeUnknown' : e.code === 'EMPTY_FILE' ? 'upload.empty' : 'upload.failed') : errorText(t, e));

  return (
    <div className="page page-form stack">
      <h1>{t('docs.title')}</h1>
      <p className="muted small">{t('docs.subtitle')}</p>
      <p className="notice notice-info small">{t('docs.privacy')}</p>

      {loading && <FormSkeleton fields={3} />}
      <UploadQueue items={uploads.items} onCancel={uploads.cancel} onRetry={uploads.retry} onDismiss={uploads.dismiss} reason={reason} />

      {(problem ?? error) && (
        <p className="notice notice-error" role="alert">
          {problem ?? error}
        </p>
      )}

      {TYPES.map(({ type, required }) => {
        const doc = have(type);
        return (
          <section key={type} className="card stack">
            <div className="spread">
              <h2>{t(`docs.${type}` as 'docs.aadhaar')}</h2>
              {doc ? (
                <span className={`badge ${TONE[doc.status] ?? 'badge-neutral'}`}>{t(`docs.status.${doc.status}` as 'docs.status.pending')}</span>
              ) : (
                <span className="badge badge-neutral">{t(required ? 'docs.required' : 'docs.optional')}</span>
              )}
            </div>

            {doc?.rejectReason && <p className="tiny" style={{ color: 'var(--danger)' }}>{doc.rejectReason}</p>}
            {doc?.last4 && <p className="small muted">XXXX XXXX {doc.last4}</p>}

            {type === 'aadhaar' && (
              <label className="field">
                {t('docs.last4Label')}
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={last4}
                  onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                />
                <span className="help">{t('docs.aadhaarNote')}</span>
              </label>
            )}

            <label className="field">
              {doc ? t('docs.uploadAgain') : t('docs.upload')}
              <input
                type="file"
                accept="image/jpeg,image/png,application/pdf"
                disabled={uploads.active}
                onChange={(e) => void upload(type, e.target.files?.[0])}
              />
            </label>
          </section>
        );
      })}
    </div>
  );
}
