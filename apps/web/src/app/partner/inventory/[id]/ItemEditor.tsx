'use client';

// One rentable item. Stock, what it costs to rent, and what is charged when it comes back damaged
// or not at all.
//
// Two things the server decides and this page only reports: lowering the stock below what bookings
// already hold is refused (`STOCK_COMMITTED`, with the lowest allowed), and an item that bookings
// point at is archived rather than deleted so their history survives.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  checkPrice,
  formatDateTime,
  paiseToRupeesInput,
  type InventoryItem,
  type ItemCategory,
  type ItemCondition,
  type ItemQuality,
  type RentPer,
  type StockMovement,
} from '@eventseva/app-shared';
import { ApiError, errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

const QUALITIES: ItemQuality[] = ['basic', 'standard', 'premium', 'custom'];
const CONDITIONS: ItemCondition[] = ['new', 'good', 'used', 'needs_repair'];

interface Form {
  name: string;
  description: string;
  categoryId: string;
  unit: string;
  rent: string;
  rentPer: RentPer;
  totalQty: string;
  repairQty: string;
  deposit: string;
  damage: string;
  missing: string;
  minQty: string;
  maxQty: string;
  minDays: string;
  maxDays: string;
  quality: ItemQuality;
  qualityLabel: string;
  condition: ItemCondition;
  isActive: boolean;
}

const blank = (categoryId: string): Form => ({
  name: '',
  description: '',
  categoryId,
  unit: 'piece',
  rent: '',
  rentPer: 'booking',
  totalQty: '',
  repairQty: '0',
  deposit: '',
  damage: '',
  missing: '',
  minQty: '1',
  maxQty: '',
  minDays: '1',
  maxDays: '',
  quality: 'standard',
  qualityLabel: '',
  condition: 'good',
  isActive: true,
});

const formOf = (i: InventoryItem): Form => ({
  name: i.name,
  description: i.description ?? '',
  categoryId: i.categoryId,
  unit: i.unit,
  rent: paiseToRupeesInput(i.rentPaise),
  rentPer: i.rentPer,
  totalQty: String(i.totalQty),
  repairQty: String(i.repairQty),
  deposit: i.depositPaise ? paiseToRupeesInput(i.depositPaise) : '',
  damage: i.damagePaise ? paiseToRupeesInput(i.damagePaise) : '',
  missing: i.missingPaise ? paiseToRupeesInput(i.missingPaise) : '',
  minQty: String(i.minQty),
  maxQty: i.maxQty ? String(i.maxQty) : '',
  minDays: String(i.minDays),
  maxDays: i.maxDays ? String(i.maxDays) : '',
  quality: i.quality,
  qualityLabel: i.qualityLabel ?? '',
  condition: i.condition,
  isActive: i.isActive,
});

/** Rupees to paise for the optional charges; empty means "not charged". */
const optionalPaise = (text: string): number | undefined => {
  if (!text.trim()) return undefined;
  const checked = checkPrice(text);
  return checked.ok ? checked.paise : undefined;
};

export function ItemEditor({ itemId }: { itemId: string | null }) {
  const { t } = useTranslation();
  const router = useRouter();

  const { data: categories } = usePartner<{ items: ItemCategory[] }>('/v1/partner/item-categories');
  const { data: item, loading } = usePartner<InventoryItem>(itemId ? `/v1/partner/inventory/${itemId}` : null);
  const { data: movements } = usePartner<{ items: StockMovement[] }>(itemId ? `/v1/partner/inventory/${itemId}/movements` : null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A new item needs the categories to put it in; an existing one needs itself.
  const ready = itemId ? !!item : !!categories?.items.length;
  const [form, setForm] = useSeededForm<Form>(ready ? (item?.id ?? 'new') : null, () =>
    item ? formOf(item) : blank(categories!.items[0].id),
  );

  if (loading && !form) return <div className="page"><p className="muted">{t('common.loading')}</p></div>;
  if (!form) return null;

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));

  async function save() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      const rent = checkPrice(form.rent);
      if (!rent.ok) throw new Error(t(`price.${rent.reason}` as 'price.invalid'));
      if (!/^\d{1,6}$/.test(form.totalQty.trim()) || Number(form.totalQty) < 1) throw new Error(t('inventory.totalRequired'));

      const body = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        categoryId: form.categoryId,
        unit: form.unit.trim() || 'piece',
        rentPaise: rent.paise,
        rentPer: form.rentPer,
        totalQty: Number(form.totalQty),
        repairQty: Number(form.repairQty || 0),
        depositPaise: optionalPaise(form.deposit),
        damagePaise: optionalPaise(form.damage),
        missingPaise: optionalPaise(form.missing),
        minQty: Number(form.minQty || 1),
        maxQty: form.maxQty.trim() ? Number(form.maxQty) : null,
        minDays: Number(form.minDays || 1),
        maxDays: form.maxDays.trim() ? Number(form.maxDays) : null,
        quality: form.quality,
        qualityLabel: form.quality === 'custom' ? form.qualityLabel.trim() : null,
        condition: form.condition,
        isActive: form.isActive,
      };

      if (itemId) await partnerApi.patch(`/v1/partner/inventory/${itemId}`, body);
      else await partnerApi.post('/v1/partner/inventory', body);
      router.push('/partner/inventory');
      router.refresh();
    } catch (e) {
      // The server knows what bookings are holding; it says the lowest stock it will accept.
      if (e instanceof ApiError && e.code === 'STOCK_COMMITTED') setError(`${e.message} (${String(e.details.minTotalQty ?? '')})`);
      else setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e));
      setBusy(false);
    }
  }

  async function remove() {
    if (!itemId) return;
    setBusy(true);
    try {
      const res = await partnerApi.delete<{ result: 'deleted' | 'archived'; openBookings: number }>(`/v1/partner/inventory/${itemId}`);
      router.push('/partner/inventory');
      router.refresh();
      if (res.result === 'archived') window.alert(t('inventory.deleteBodyKept'));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '44rem' }}>
      <h1>{itemId ? t('inventory.editTitle') : t('inventory.newTitle')}</h1>

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <section className="card stack">
          <label className="field">
            {t('inventory.name')}
            <input type="text" required maxLength={80} placeholder={t('inventory.namePlaceholder')} value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <div className="row">
            <label className="field grow">
              {t('inventory.category')}
              <select value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
                {(categories?.items ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameEn}
                  </option>
                ))}
              </select>
            </label>
            <label className="field grow">
              {t('inventory.unit')}
              <input type="text" maxLength={20} placeholder={t('inventory.unitPlaceholder')} value={form.unit} onChange={(e) => set({ unit: e.target.value })} />
            </label>
          </div>
          <label className="field">
            {t('inventory.description')}
            <textarea maxLength={500} placeholder={t('inventory.descriptionPlaceholder')} value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </label>
        </section>

        <section className="card stack">
          <h2>{t('inventory.price')}</h2>
          <div className="row">
            <label className="field grow">
              {t('inventory.price')}
              <input type="text" inputMode="decimal" value={form.rent} onChange={(e) => set({ rent: e.target.value })} />
            </label>
            <fieldset className="stack grow" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="field">{t('serviceConfig.howPriced')}</legend>
              <div className="chips">
                {(['booking', 'day'] as const).map((per) => (
                  <button key={per} type="button" className="chip" aria-pressed={form.rentPer === per} onClick={() => set({ rentPer: per })}>
                    {t(per === 'day' ? 'inventory.perDay' : 'inventory.perBooking')}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="row">
            <label className="field grow">
              {t('inventory.total')}
              <input type="number" min={1} required value={form.totalQty} onChange={(e) => set({ totalQty: e.target.value })} />
            </label>
            <label className="field grow">
              {t('inventory.repair')}
              <input type="number" min={0} value={form.repairQty} onChange={(e) => set({ repairQty: e.target.value })} />
              <span className="help">{t('inventory.repairHint')}</span>
            </label>
          </div>
        </section>

        <section className="card stack">
          <h2>{t('inventory.chargesTitle')}</h2>
          <div className="row">
            <label className="field grow">
              {t('inventory.deposit')}
              <input type="text" inputMode="decimal" value={form.deposit} onChange={(e) => set({ deposit: e.target.value })} />
              <span className="help">{t('inventory.depositHint')}</span>
            </label>
            <label className="field grow">
              {t('inventory.damage')}
              <input type="text" inputMode="decimal" value={form.damage} onChange={(e) => set({ damage: e.target.value })} />
            </label>
            <label className="field grow">
              {t('inventory.missing')}
              <input type="text" inputMode="decimal" value={form.missing} onChange={(e) => set({ missing: e.target.value })} />
            </label>
          </div>
        </section>

        <section className="card stack">
          <h2>{t('rent.title')}</h2>
          <div className="row">
            <label className="field grow">
              {t('inventory.minQty')}
              <input type="number" min={1} value={form.minQty} onChange={(e) => set({ minQty: e.target.value })} />
            </label>
            <label className="field grow">
              {t('inventory.maxQty')}
              <input type="number" min={1} placeholder={t('inventory.noLimit')} value={form.maxQty} onChange={(e) => set({ maxQty: e.target.value })} />
            </label>
            <label className="field grow">
              {t('inventory.minDays')}
              <input type="number" min={1} value={form.minDays} onChange={(e) => set({ minDays: e.target.value })} />
            </label>
            <label className="field grow">
              {t('inventory.maxDays')}
              <input type="number" min={1} placeholder={t('inventory.noLimit')} value={form.maxDays} onChange={(e) => set({ maxDays: e.target.value })} />
            </label>
          </div>
        </section>

        <section className="card stack">
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('inventory.qualityTitle')}</legend>
            <div className="chips">
              {QUALITIES.map((q) => (
                <button key={q} type="button" className="chip" aria-pressed={form.quality === q} onClick={() => set({ quality: q })}>
                  {t(`inventory.quality.${q}` as 'inventory.quality.basic')}
                </button>
              ))}
            </div>
          </fieldset>
          {form.quality === 'custom' && (
            <label className="field">
              {t('inventory.qualityLabel')}
              <input type="text" maxLength={40} value={form.qualityLabel} onChange={(e) => set({ qualityLabel: e.target.value })} />
            </label>
          )}

          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field">{t('inventory.conditionTitle')}</legend>
            <div className="chips">
              {CONDITIONS.map((c) => (
                <button key={c} type="button" className="chip" aria-pressed={form.condition === c} onClick={() => set({ condition: c })}>
                  {t(`inventory.condition.${c}` as 'inventory.condition.new')}
                </button>
              ))}
            </div>
          </fieldset>
          {form.condition === 'needs_repair' && <p className="notice notice-warning small">{t('inventory.needsRepairNote')}</p>}

          <label className="row">
            <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
            <span>{t('inventory.visible')}</span>
          </label>
        </section>

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button className="btn" type="submit" disabled={busy || !form.name.trim()}>
            {busy ? t('common.saving') : t('common.saveChanges')}
          </button>
          <Link className="chip" href="/partner/inventory">
            {t('common.cancel')}
          </Link>
          {itemId && (
            <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void remove()}>
              {t('inventory.delete')}
            </button>
          )}
        </div>
      </form>

      {itemId && movements && movements.items.length > 0 && (
        <section className="card stack">
          <h2>{t('inventory.history')}</h2>
          <ul className="stack small" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {movements.items.slice(0, 20).map((m) => (
              <li key={m.id} className="spread">
                <span>
                  {t(`inventory.moves.${m.kind}` as 'inventory.moves.dispatch')} · {m.qty}
                </span>
                <span className="muted">{formatDateTime(m.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
