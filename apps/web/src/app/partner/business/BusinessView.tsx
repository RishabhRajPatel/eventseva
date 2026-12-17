'use client';

// The business itself: starting one, editing it, and sending it for review. The same three steps
// the Partner app's onboarding walks, on one page — a browser has room for it, and a vendor who
// has already been approved only ever sees the edit form.
//
// The category is chosen once and then fixed by the API (`CATEGORY_LOCKED`), because it decides how
// everything in the catalogue is booked.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormSkeleton } from '@/components/States';
import { errorText } from '@eventseva/app-shared';
import type { Category, City, OwnVendor } from '@eventseva/app-shared';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

interface Form {
  businessName: string;
  categoryId: number | null;
  area: string;
  address: string;
  about: string;
  serviceRadiusKm: string;
}

// The city is not in the form. EventSeva runs in one city, there is nothing to choose, and holding
// it here once meant holding whatever `/v1/cities` had answered by the time the form was seeded —
// which was nothing, so every new vendor posted `cityId: null` and was refused. It is read at
// submit time instead, from the list or from the business being edited.
const emptyForm = (): Form => ({
  businessName: '',
  categoryId: null,
  area: '',
  address: '',
  about: '',
  serviceRadiusKm: '',
});

const formOf = (v: OwnVendor): Form => ({
  businessName: v.businessName,
  categoryId: v.category.id,
  area: v.area ?? '',
  address: v.address ?? '',
  about: v.about ?? '',
  serviceRadiusKm: v.serviceRadiusKm ? String(v.serviceRadiusKm) : '',
});

export function BusinessView() {
  const { t } = useTranslation();
  // 404 here means "no business yet", which is the start of onboarding rather than an error.
  const { data: vendor, error: loadError, loading, reload } = usePartner<OwnVendor>('/v1/partner/vendor');
  const { data: cities } = usePartner<{ items: City[] }>('/v1/cities');
  const { data: categories } = usePartner<{ items: Category[] }>('/v1/categories');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // A 404 from `/v1/partner/vendor` is not an error: it means there is no business yet, which is
  // the start of onboarding. Either way the form is seeded once, from what the server has.
  const [form, setForm] = useSeededForm<Form>(vendor ? vendor.id : loadError ? 'none' : null, () =>
    vendor ? formOf(vendor) : emptyForm(),
  );

  /** Where the business is. One city today; the list is the authority, not the form. */
  const cityId = vendor?.city.id ?? cities?.items[0]?.id ?? null;

  const set = (patch: Partial<Form>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setSaved(false);
  };

  const exists = !!vendor;
  const locked = exists && vendor.status === 'approved';
  const editable = !exists || ['draft', 'rejected'].includes(vendor.status);

  async function save() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      // A new business needs both; without the city list there is nothing to send, so say so
      // rather than letting the server answer with a field name.
      if (!exists && (!form.categoryId || !cityId)) throw new Error(t('business.cityMissing'));
      const body = {
        businessName: form.businessName.trim(),
        ...(exists ? {} : { categoryId: form.categoryId, cityId }),
        area: form.area.trim() || null,
        address: form.address.trim() || null,
        about: form.about.trim() || null,
        serviceRadiusKm: form.serviceRadiusKm.trim() ? Number(form.serviceRadiusKm) : null,
      };
      if (exists) await partnerApi.patch<OwnVendor>('/v1/partner/vendor', body);
      else await partnerApi.post<OwnVendor>('/v1/partner/vendor', body);
      setSaved(true);
      reload();
      // The shell reads the business's state from the session cookie, which the next login
      // refreshes; a reload here is enough for this tab to show the new state.
      if (!exists) window.location.reload();
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  async function submitForReview() {
    setBusy(true);
    setError(null);
    try {
      await partnerApi.post('/v1/partner/vendor/submit');
      window.location.reload();
    } catch (e) {
      setError(errorText(t, e));
      setBusy(false);
    }
  }

  if (loading && !form) return <div className="page"><FormSkeleton fields={5} /></div>;
  if (!form) return null;

  const missing = vendor?.missingForReview ?? [];

  return (
    <div className="page page-read stack">
      <h1>{exists ? t('business.title') : t('onboarding.businessTitle')}</h1>
      {!exists && <p className="muted">{t('onboarding.businessSubtitle')}</p>}

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          {t('business.name')}
          <input
            type="text"
            required
            maxLength={80}
            placeholder={t('business.namePlaceholder')}
            value={form.businessName}
            onChange={(e) => set({ businessName: e.target.value })}
          />
        </label>

        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field">{t('business.category')}</legend>
          {locked ? (
            <>
              <p>{vendor.category.name}</p>
              <p className="tiny muted">{t('business.categoryLocked')}</p>
            </>
          ) : (
            <div className="chips">
              {(categories?.items ?? []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="chip"
                  aria-pressed={form.categoryId === c.id}
                  disabled={exists}
                  onClick={() => set({ categoryId: c.id })}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </fieldset>

        <label className="field">
          {cityId && cities ? t('business.areaIn', { city: cities.items.find((c) => c.id === cityId)?.name ?? '' }) : t('business.area')}
          <input type="text" maxLength={80} placeholder={t('business.areaPlaceholder')} value={form.area} onChange={(e) => set({ area: e.target.value })} />
        </label>

        <label className="field">
          {t('business.address')}
          <input type="text" maxLength={200} placeholder={t('business.addressPlaceholder')} value={form.address} onChange={(e) => set({ address: e.target.value })} />
          <span className="help">{t('business.addressHint')}</span>
        </label>

        <label className="field">
          {t('business.about')}
          <textarea maxLength={1500} placeholder={t('business.aboutPlaceholder')} value={form.about} onChange={(e) => set({ about: e.target.value })} />
          <span className="help">
            {t('business.aboutHint', { min: 20 })} · {t('business.aboutCount', { n: form.about.length })}
          </span>
        </label>

        <label className="field">
          {t('business.radius')}
          <input
            type="number"
            min={1}
            max={500}
            value={form.serviceRadiusKm}
            onChange={(e) => set({ serviceRadiusKm: e.target.value.replace(/\D/g, '').slice(0, 3) })}
          />
          <span className="help">{t('business.radiusHint')}</span>
        </label>

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}
        {saved && <p className="small" style={{ color: 'var(--success-ink)' }}>{t('business.saved')}</p>}
        {exists && !editable && <p className="tiny muted">{t('business.reviewNote')}</p>}

        <button className="btn" type="submit" disabled={busy || !form.businessName.trim() || (!exists && !form.categoryId)}>
          {busy ? t('common.saving') : exists ? t('common.saveChanges') : t('common.continue')}
        </button>
      </form>

      {exists && editable && (
        <section className="card stack">
          <h2>{t('onboarding.submitTitle')}</h2>
          <p className="muted small">{t('onboarding.submitSubtitle')}</p>
          {missing.length > 0 && (
            <>
              <p className="small">{t('onboarding.checklist')}</p>
              <ul className="small">
                {missing.map((m) => (
                  // The API says `services_or_packages`; the checklist calls it `services`.
                  <li key={m}>{t(`onboarding.check.${m === 'services_or_packages' ? 'services' : m}` as 'onboarding.check.area')}</li>
                ))}
              </ul>
            </>
          )}
          <button className="btn" type="button" disabled={busy || missing.length > 0} onClick={() => void submitForReview()}>
            {t('onboarding.submit')}
          </button>
          {/* The three things a checklist item usually sends them to. */}
          <nav className="row small" aria-label={t('onboarding.checklist')}>
            <Link href="/partner/services">{t('onboarding.servicesTitle')}</Link>
            <Link href="/partner/photos">{t('photos.title')}</Link>
            <Link href="/partner/documents">{t('docs.title')}</Link>
            <Link href="/partner/bank">{t('bank.title')}</Link>
          </nav>
        </section>
      )}
    </div>
  );
}
