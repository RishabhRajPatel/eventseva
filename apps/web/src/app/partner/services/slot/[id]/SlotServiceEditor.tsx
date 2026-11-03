'use client';

// A day-and-slot service: one price, one unit, and how many guests it is for. These are the simple
// ones — halls, DJs booked by the evening — priced as `unit price × quantity` by the server.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COUNTED_UNITS, checkPrice, paiseToRupeesInput, rupees, type OwnVendor, type PricingUnit } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

const UNITS: PricingUnit[] = ['per_event', 'per_day', 'per_shift', 'per_plate', 'per_hour', 'per_km', 'per_room_night', 'per_person'];

interface Form {
  title: string;
  description: string;
  price: string;
  unit: PricingUnit;
  minGuests: string;
  maxGuests: string;
}

export function SlotServiceEditor({ serviceId }: { serviceId: string | null }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: vendor, loading } = usePartner<OwnVendor>('/v1/partner/vendor');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existing = serviceId ? vendor?.services.find((s) => s.id === serviceId) : undefined;
  const ready = vendor && (!serviceId || existing);
  const [form, setForm] = useSeededForm<Form>(ready ? (existing?.id ?? 'new') : null, () =>
    existing
      ? {
          title: existing.title,
          description: existing.description ?? '',
          price: paiseToRupeesInput(existing.pricePaise),
          unit: existing.unit,
          minGuests: existing.minGuests ? String(existing.minGuests) : '',
          maxGuests: existing.maxGuests ? String(existing.maxGuests) : '',
        }
      : // A caterer's prices are nearly always per plate; everyone else's are per event.
        { title: '', description: '', price: '', unit: vendor!.category.slug === 'catering' ? 'per_plate' : 'per_event', minGuests: '', maxGuests: '' },
  );

  if (loading && !form) return <div className="page"><p className="muted">{t('common.loading')}</p></div>;
  if (!form) return null;

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const counted = COUNTED_UNITS.includes(form.unit);
  const priced = checkPrice(form.price);

  async function save() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      const price = checkPrice(form.price);
      if (!price.ok) throw new Error(t(`price.${price.reason}` as 'price.invalid'));
      const body = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        pricePaise: price.paise,
        unit: form.unit,
        minGuests: form.minGuests.trim() ? Number(form.minGuests) : null,
        maxGuests: form.maxGuests.trim() ? Number(form.maxGuests) : null,
      };
      if (serviceId) await partnerApi.patch(`/v1/partner/services/${serviceId}`, body);
      else await partnerApi.post('/v1/partner/services', body);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e));
      setBusy(false);
    }
  }

  async function remove() {
    if (!serviceId) return;
    setBusy(true);
    try {
      await partnerApi.delete(`/v1/partner/services/${serviceId}`);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '36rem' }}>
      <h1>{serviceId ? t('service.editTitle') : t('catalog.newService')}</h1>

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          {t('service.title')}
          <input type="text" required maxLength={80} value={form.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label className="field">
          {t('service.description')}
          <textarea maxLength={500} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </label>

        <div className="row">
          <label className="field grow">
            {t('service.price')}
            <input type="text" inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} />
            <span className="help">{priced.ok ? t('price.preview', { amount: rupees(priced.paise) }) : t('price.hint')}</span>
          </label>
          <label className="field grow">
            {t('service.unit')}
            <select value={form.unit} onChange={(e) => set({ unit: e.target.value as PricingUnit })}>
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {t(`unit.${u}` as 'unit.per_event')}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Only a counted unit asks "how many", so only then is a range worth setting. */}
        {counted && (
          <div className="row">
            <label className="field grow">
              {t('service.minGuests')}
              <input type="number" min={1} value={form.minGuests} onChange={(e) => set({ minGuests: e.target.value })} />
            </label>
            <label className="field grow">
              {t('service.maxGuests')}
              <input type="number" min={1} value={form.maxGuests} onChange={(e) => set({ maxGuests: e.target.value })} />
            </label>
          </div>
        )}

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button className="btn" type="submit" disabled={busy || !form.title.trim()}>
            {busy ? t('common.saving') : t('common.saveChanges')}
          </button>
          <Link className="chip" href="/partner/services">
            {t('common.cancel')}
          </Link>
          {serviceId && (
            <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void remove()}>
              {t('service.delete')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
