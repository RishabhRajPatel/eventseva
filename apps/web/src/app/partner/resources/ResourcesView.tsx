'use client';

// The things a vendor's services are booked against: cars and their drivers, halls, artists, staff.
// A service points at one of these, and the engine holds it for the hours it is booked — which is
// why a car vendor could configure a service on the dashboard but never say which car it was.
//
// Which kinds this vendor has, and what is asked about each, come from the server
// (`/v1/partner/service-setup`): a category that books the vendor's own team has none, and a new
// detail added to the vehicle template appears here without a change to this file. Vehicles and
// drivers are checked by EventSeva before a customer can book them, so their papers go up here too
// — privately, exactly as the Partner app sends them.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DOC_TYPES,
  bookable,
  fieldErrors,
  initialValues,
  missingDocs,
  noHireMode,
  resourceKinds,
  toValues,
  type FieldValues,
  type ResourceKind,
  type ServiceSetup,
  type VendorResource,
} from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { VendorField } from '@/components/partner/VendorField';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { UploadError, uploadForVendor } from '@/lib/upload';
import { useUploads } from '@/lib/use-uploads';
import { UploadQueue } from '@/components/UploadQueue';
import { usePartner } from '@/lib/use-partner';

const VERIFY_TONE: Record<VendorResource['verification'], string> = {
  not_required: 'badge-neutral',
  pending: 'badge-waiting',
  approved: 'badge-success',
  rejected: 'badge-danger',
  suspended: 'badge-danger',
};
const DOC_TONE: Record<string, string> = { approved: 'badge-success', pending: 'badge-waiting', rejected: 'badge-danger' };

export function ResourcesView() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const setup = usePartner<ServiceSetup>('/v1/partner/service-setup');
  const list = usePartner<{ items: VendorResource[] }>('/v1/partner/resources');
  const [adding, setAdding] = useState<ResourceKind | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const kinds = setup.data ? resourceKinds(setup.data) : [];
  const problem = setup.error ?? list.error;

  function saved() {
    setAdding(null);
    setEditing(null);
    list.reload();
  }

  return (
    <div className="page stack" style={{ maxWidth: '44rem' }}>
      <h1>{t('web.resources.title')}</h1>
      <p className="muted small">{t('web.resources.subtitle')}</p>

      {(setup.loading || list.loading) && <p className="muted">{t('common.loading')}</p>}
      {problem && (
        <p className="notice notice-error" role="alert">
          {problem}
        </p>
      )}

      {setup.data && !kinds.length && (
        <p className="notice notice-info">
          {t('web.resources.noneForCategory')}{' '}
          <Link href="/partner/services">{t('web.nav.services')}</Link>
        </p>
      )}

      {kinds.map((kind) => {
        const mine = (list.data?.items ?? []).filter((r) => r.kind === kind);
        return (
          <section key={kind} className="stack">
            <div className="spread">
              <h2>{t(`engine.resources.${kind}` as 'engine.resources.vehicle')}</h2>
              <button type="button" className="btn btn-small" onClick={() => { setEditing(null); setAdding(adding === kind ? null : kind); }}>
                {t(`engine.addResource.${kind}` as 'engine.addResource.vehicle')}
              </button>
            </div>

            {adding === kind && setup.data && (
              <ResourceForm setup={setup.data} lang={lang} kind={kind} resource={null} onDone={saved} onCancel={() => setAdding(null)} />
            )}

            {!mine.length && adding !== kind && <p className="muted small">{t('web.resources.noneYet')}</p>}

            {mine.map((r) =>
              editing === r.id && setup.data ? (
                <ResourceForm key={r.id} setup={setup.data} lang={lang} kind={r.kind} resource={r} onDone={saved} onCancel={() => setEditing(null)} />
              ) : (
                <article key={r.id} className="card stack">
                  <div className="spread">
                    <h3>{r.name}</h3>
                    <span className={`badge ${VERIFY_TONE[r.verification]}`}>
                      {r.verification === 'not_required' ? t(`engine.status.${r.status}` as 'engine.status.active') : t(`engine.verification.${r.verification}` as 'engine.verification.pending')}
                    </span>
                  </div>

                  {r.rejectReason && <p className="small" style={{ color: 'var(--danger)' }}>{r.rejectReason}</p>}
                  {r.status === 'maintenance' && <p className="small muted">{t('engine.maintenanceNote')}</p>}
                  {!bookable(r) && r.verification === 'pending' && <p className="small muted">{t('engine.verificationBody.pending')}</p>}

                  <Details resource={r} setup={setup.data} lang={lang} />

                  <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => { setAdding(null); setEditing(r.id); }}>
                      {t('common.change')}
                    </button>
                  </div>

                  {DOC_TYPES[r.kind] && <Papers resource={r} onChange={() => list.reload()} />}
                </article>
              )
            )}
          </section>
        );
      })}
    </div>
  );
}

/** What the vendor filled in, read back in the words the template used. */
function Details({ resource: r, setup, lang }: { resource: VendorResource; setup: ServiceSetup | null; lang: Language }) {
  const { t } = useTranslation();
  const fields = setup?.resourceFields[r.kind] ?? [];
  const lines = fields
    .map((f) => {
      const v = r.attributes[f.key];
      if (v === undefined || v === null || v === '') return null;
      const shown =
        f.type === 'boolean'
          ? t(v ? 'common.yes' : 'common.no')
          : f.type === 'select'
            ? ((f.options ?? []).find((o) => o.value === v)?.label[lang === 'hi' ? 'hi' : 'en'] ?? String(v))
            : String(v);
      return `${lang === 'hi' ? f.label.hi : f.label.en}: ${shown}`;
    })
    .filter(Boolean);
  if (!lines.length) return null;
  return <p className="small muted">{lines.join(' · ')}</p>;
}

function ResourceForm({
  setup,
  lang,
  kind,
  resource,
  onDone,
  onCancel,
}: {
  setup: ServiceSetup;
  lang: Language;
  kind: ResourceKind;
  resource: VendorResource | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const fields = setup.resourceFields[kind] ?? [];
  const [name, setName] = useState(resource?.name ?? '');
  const [values, setValues] = useState<FieldValues>(() => initialValues(fields, resource?.attributes));
  const [status, setStatus] = useState<'active' | 'maintenance'>(resource?.status === 'maintenance' ? 'maintenance' : 'active');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const attrErrors = fieldErrors(fields, values);
  const noMode = noHireMode(kind, values);
  const nameError = name.trim().length < 2 ? t(name.trim() ? 'form.short' : 'engine.nameRequired') : null;
  const canSave = !nameError && !Object.keys(attrErrors).length && !noMode;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!canSave || busy) return;
    setBusy(true);
    setProblem(null);
    const body = { ...(resource ? { status } : { kind }), name: name.trim(), attributes: toValues(fields, values) };
    try {
      if (resource) await partnerApi.patch(`/v1/partner/resources/${resource.id}`, body);
      else await partnerApi.post('/v1/partner/resources', body);
      onDone();
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!resource || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await partnerApi.delete(`/v1/partner/resources/${resource.id}`);
      onDone();
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={(e) => void submit(e)}>
      <h3>{t(resource ? 'engine.editResource' : `engine.addResource.${kind}` as 'engine.addResource.vehicle')}</h3>

      {problem && (
        <p className="notice notice-error" role="alert">
          {problem}
        </p>
      )}

      <label className="field">
        {t(`engine.resourceName.${kind}` as 'engine.resourceName.vehicle')}
        <input
          type="text"
          maxLength={80}
          value={name}
          placeholder={t(`engine.resourceNamePlaceholder.${kind}` as 'engine.resourceNamePlaceholder.vehicle')}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {tried && nameError && (
        <p className="notice notice-error small" role="alert">
          {nameError}
        </p>
      )}

      {fields.map((f) => (
        <VendorField
          key={f.key}
          field={f}
          lang={lang}
          value={values[f.key]}
          onChange={(v) => setValues({ ...values, [f.key]: v })}
          error={tried ? (attrErrors[f.key] ?? null) : null}
        />
      ))}

      {tried && noMode && (
        <p className="notice notice-error small" role="alert">
          {t('engine.chooseMode')}
        </p>
      )}

      {resource && (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: '0.375rem' }}>
          <legend className="field">{t('engine.availability')}</legend>
          <div className="chips">
            {(['active', 'maintenance'] as const).map((s) => (
              <button key={s} type="button" className="chip" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {t(`engine.status.${s}` as 'engine.status.active')}
              </button>
            ))}
          </div>
          {status === 'maintenance' && <span className="help">{t('engine.maintenanceNote')}</span>}
        </fieldset>
      )}

      {!resource && DOC_TYPES[kind] && <p className="notice notice-info small">{t('engine.docsAfterSave')}</p>}

      <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
        <button className="btn" type="submit" disabled={busy}>
          {busy ? t('common.saving') : resource ? t('common.saveChanges') : t('common.add')}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </button>
        {resource && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>
            {t('common.delete')}
          </button>
        )}
      </div>
    </form>
  );
}

/** The RC, insurance and licence EventSeva checks. Private: the same signed, non-public upload the
 *  KYC page uses, registered against this car or driver. */
function Papers({ resource: r, onChange }: { resource: VendorResource; onChange: () => void }) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<string | null>(null);
  const missing = missingDocs(r);

  async function upload(docType: string, file: File | undefined) {
    if (!file) return;
    setProblem(null);
    uploads.add([file], docType);
  }

  /** One vehicle paper at a time, each with its own progress and cancel (UX.md §6). */
  const uploads = useUploads<string>(async (file, opts, docType) => {
    const up = await uploadForVendor(file, 'document', opts);
    await partnerApi.post(`/v1/partner/resources/${r.id}/documents`, {
      publicId: up.publicId,
      version: up.version,
      signature: up.signature,
      docType,
      format: up.format,
    });
  }, onChange);

  const reason = (e: unknown) => (e instanceof UploadError ? t(e.code === 'SIZE_UNKNOWN' ? 'upload.sizeUnknown' : e.code === 'EMPTY_FILE' ? 'upload.empty' : 'upload.failed') : errorMessage(e));

  return (
    <section className="stack" style={{ gap: '0.5rem' }}>
      <h4>{t('engine.papers')}</h4>
      <UploadQueue items={uploads.items} onCancel={uploads.cancel} onRetry={uploads.retry} onDismiss={uploads.dismiss} reason={reason} />
      <p className="tiny muted">{t('engine.papersHint')}</p>
      {missing.length > 0 && <p className="notice notice-warning small">{t('web.resources.papersMissing')}</p>}
      {problem && (
        <p className="notice notice-error small" role="alert">
          {problem}
        </p>
      )}
      {(DOC_TYPES[r.kind] ?? []).map((d) => {
        const doc = r.documents.find((x) => x.docType === d.type);
        return (
          <div key={d.type} className="stack" style={{ gap: '0.25rem' }}>
            <div className="spread">
              <span className="small">{t(`engine.doc.${d.type}` as 'engine.doc.vehicle_rc')}</span>
              {doc ? (
                <span className={`badge ${DOC_TONE[doc.status] ?? 'badge-neutral'}`}>{t(`docs.status.${doc.status}` as 'docs.status.pending')}</span>
              ) : (
                <span className="badge badge-neutral">{t(d.required ? 'docs.required' : 'docs.optional')}</span>
              )}
            </div>
            {doc?.rejectReason && <p className="tiny" style={{ color: 'var(--danger)' }}>{doc.rejectReason}</p>}
            <label className="field">
              <span className="tiny">{doc ? t('docs.uploadAgain') : t('docs.upload')}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,application/pdf"
                disabled={uploads.active}
                onChange={(e) => void upload(d.type, e.target.files?.[0])}
              />
            </label>
          </div>
        );
      })}
    </section>
  );
}
