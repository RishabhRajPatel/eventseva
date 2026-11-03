'use client';

// Settings that apply to every rental this vendor takes: delivery, the smallest order worth doing,
// how much notice they need, and the time they need before and after to set up and pack down. The
// booking engine reads these on every quote, which is why they live with the stock rather than on
// each item.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkPrice, paiseToRupeesInput, type RentalSettings } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

interface Form {
  deliveryFee: string;
  travelFreeKm: string;
  travelPerKm: string;
  minOrder: string;
  taxPercent: number;
  leadTimeHours: string;
  setupMin: string;
  dismantleMin: string;
  bufferAfterMin: string;
  approval: 'vendor' | 'auto';
  instructions: string;
}

const formOf = (s: RentalSettings): Form => ({
  deliveryFee: s.deliveryFeePaise ? paiseToRupeesInput(s.deliveryFeePaise) : '',
  travelFreeKm: s.travelFreeKm ? String(s.travelFreeKm) : '',
  travelPerKm: s.travelPerKmPaise ? paiseToRupeesInput(s.travelPerKmPaise) : '',
  minOrder: s.minOrderPaise ? paiseToRupeesInput(s.minOrderPaise) : '',
  taxPercent: s.taxPercent ?? 0,
  leadTimeHours: s.leadTimeHours ? String(s.leadTimeHours) : '',
  setupMin: String((s.setupMin ?? 0) / 60),
  dismantleMin: String((s.dismantleMin ?? 0) / 60),
  bufferAfterMin: String((s.bufferAfterMin ?? 0) / 60),
  approval: s.approval ?? 'vendor',
  instructions: s.instructions ?? '',
});

/** Empty means "not charged" / "no limit", which the API takes as null. */
const paiseOrNull = (text: string): number | null => {
  if (!text.trim()) return null;
  const checked = checkPrice(text);
  return checked.ok ? checked.paise : null;
};
const numberOrNull = (text: string): number | null => (text.trim() ? Number(text) : null);

export function RentalSettingsView() {
  const { t } = useTranslation();
  const { data, loading } = usePartner<RentalSettings>('/v1/partner/rental-settings');

  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // There is one set of settings, so once it has arrived the form never re-seeds.
  const [form, setForm] = useSeededForm<Form>(data ? 'settings' : null, () => formOf(data!));

  if (loading && !form) return <div className="page"><p className="muted">{t('common.loading')}</p></div>;
  if (!form) return null;

  const set = (patch: Partial<Form>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setSaved(false);
  };

  async function save() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      await partnerApi.put('/v1/partner/rental-settings', {
        deliveryFeePaise: paiseOrNull(form.deliveryFee) ?? 0,
        travelFreeKm: numberOrNull(form.travelFreeKm),
        travelPerKmPaise: paiseOrNull(form.travelPerKm),
        minOrderPaise: paiseOrNull(form.minOrder),
        taxPercent: form.taxPercent,
        leadTimeHours: numberOrNull(form.leadTimeHours),
        setupMin: Math.round(Number(form.setupMin || 0) * 60),
        dismantleMin: Math.round(Number(form.dismantleMin || 0) * 60),
        bufferAfterMin: Math.round(Number(form.bufferAfterMin || 0) * 60),
        approval: form.approval,
        instructions: form.instructions.trim() || null,
      });
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '40rem' }}>
      <div className="spread">
        <h1>{t('rentalSettings.title')}</h1>
        <Link className="chip" href="/partner/inventory">
          {t('common.back')}
        </Link>
      </div>

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="row">
          <label className="field grow">
            {t('rentalSettings.deliveryFee')}
            <input type="text" inputMode="decimal" value={form.deliveryFee} onChange={(e) => set({ deliveryFee: e.target.value })} />
          </label>
          <label className="field grow">
            {t('rentalSettings.minOrder')}
            <input type="text" inputMode="decimal" value={form.minOrder} onChange={(e) => set({ minOrder: e.target.value })} />
          </label>
        </div>

        <div className="row">
          <label className="field grow">
            {t('rentalSettings.freeKm')}
            <input type="number" min={0} value={form.travelFreeKm} onChange={(e) => set({ travelFreeKm: e.target.value })} />
          </label>
          <label className="field grow">
            {t('rentalSettings.perKm')}
            <input type="text" inputMode="decimal" value={form.travelPerKm} onChange={(e) => set({ travelPerKm: e.target.value })} />
          </label>
        </div>

        <div className="row">
          <label className="field grow">
            {t('rentalSettings.leadHours')}
            <input type="number" min={0} value={form.leadTimeHours} onChange={(e) => set({ leadTimeHours: e.target.value })} />
          </label>
          <label className="field grow">
            {t('rentalSettings.setupHours')}
            <input type="number" min={0} value={form.setupMin} onChange={(e) => set({ setupMin: e.target.value })} />
          </label>
          <label className="field grow">
            {t('rentalSettings.pickupHours')}
            <input type="number" min={0} value={form.dismantleMin} onChange={(e) => set({ dismantleMin: e.target.value })} />
          </label>
          <label className="field grow">
            {t('rentalSettings.cleaningHours')}
            <input type="number" min={0} value={form.bufferAfterMin} onChange={(e) => set({ bufferAfterMin: e.target.value })} />
          </label>
        </div>

        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field">{t('rentalSettings.approval')}</legend>
          <div className="chips">
            {(['vendor', 'auto'] as const).map((a) => (
              <button key={a} type="button" className="chip" aria-pressed={form.approval === a} onClick={() => set({ approval: a })}>
                {t(a === 'auto' ? 'rentalSettings.approvalAuto' : 'rentalSettings.approvalVendor')}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="field">
          {t('rentalSettings.instructions')}
          <textarea maxLength={1000} placeholder={t('rentalSettings.instructionsPlaceholder')} value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} />
        </label>

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}
        {saved && <p className="small" style={{ color: 'var(--success-ink)' }}>{t('rentalSettings.saved')}</p>}

        <button className="btn" type="submit" disabled={busy}>
          {busy ? t('common.saving') : t('common.saveChanges')}
        </button>
      </form>
    </div>
  );
}
