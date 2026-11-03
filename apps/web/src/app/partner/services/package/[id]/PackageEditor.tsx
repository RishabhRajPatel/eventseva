'use client';

// A vendor's own package: a list of what is included, at one price. The items are plain lines the
// customer reads — the API takes up to 20 of them.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkPrice, paiseToRupeesInput, rupees, type OwnVendor } from '@eventseva/app-shared';
import { errorMessage } from '@/lib/api';
import { partnerApi } from '@/lib/partner-api';
import { usePartner } from '@/lib/use-partner';
import { useSeededForm } from '@/lib/use-seeded-form';

const MAX_ITEMS = 20;

export function PackageEditor({ packageId }: { packageId: string | null }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: vendor, loading } = usePartner<OwnVendor>('/v1/partner/vendor');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existing = packageId ? vendor?.packages.find((p) => p.id === packageId) : undefined;
  const ready = vendor && (!packageId || existing);
  const [form, setForm] = useSeededForm<{ title: string; price: string; items: string }>(ready ? (existing?.id ?? 'new') : null, () =>
    existing
      ? { title: existing.title, price: paiseToRupeesInput(existing.pricePaise), items: existing.items.join('\n') }
      : { title: '', price: '', items: '' },
  );

  if (loading && !form) return <div className="page"><p className="muted">{t('common.loading')}</p></div>;
  if (!form) return null;

  // One line per thing included; blank lines are just spacing while typing.
  const items = form.items.split('\n').map((l) => l.trim()).filter(Boolean);
  const priced = checkPrice(form.price);

  async function save() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      const price = checkPrice(form.price);
      if (!price.ok) throw new Error(t(`price.${price.reason}` as 'price.invalid'));
      if (!items.length || items.length > MAX_ITEMS) throw new Error(t(items.length ? 'package.itemsMax' : 'package.itemsRequired', { max: MAX_ITEMS }));
      const body = { title: form.title.trim(), items, pricePaise: price.paise };
      if (packageId) await partnerApi.patch(`/v1/partner/packages/${packageId}`, body);
      else await partnerApi.post('/v1/partner/packages', body);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e));
      setBusy(false);
    }
  }

  async function remove() {
    if (!packageId) return;
    setBusy(true);
    try {
      await partnerApi.delete(`/v1/partner/packages/${packageId}`);
      router.push('/partner/services');
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="page stack" style={{ maxWidth: '36rem' }}>
      <h1>{packageId ? t('package.editTitle') : t('catalog.newPackage')}</h1>

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          {t('package.title')}
          <input type="text" required maxLength={80} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </label>

        <label className="field">
          {t('package.items', { n: items.length, max: MAX_ITEMS })}
          <textarea rows={8} value={form.items} onChange={(e) => setForm({ ...form, items: e.target.value })} />
          <span className="help">
            {t('web.itemsHint')} · {items.length} / {MAX_ITEMS}
          </span>
        </label>

        <label className="field">
          {t('package.price')}
          <input type="text" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          <span className="help">{priced.ok ? t('price.preview', { amount: rupees(priced.paise) }) : t('price.hint')}</span>
        </label>

        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button className="btn" type="submit" disabled={busy || !form.title.trim() || !items.length}>
            {busy ? t('common.saving') : t('common.saveChanges')}
          </button>
          <Link className="chip" href="/partner/services">
            {t('common.cancel')}
          </Link>
          {packageId && (
            <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void remove()}>
              {t('package.delete')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
