'use client';

// What a vendor rents out, and how much of it is free. `availableNow` and `openBookings` are the
// server's — stock is held by bookings and released when a return is verified, and no client
// arithmetic could get that right.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { rupees, type InventoryItem, type ItemCategory } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

export function InventoryView() {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');

  const { data: categories } = usePartner<{ items: ItemCategory[] }>('/v1/partner/item-categories');
  const { data, error, loading } = usePartner<{ items: InventoryItem[] }>('/v1/partner/inventory', {
    q: q.trim() || undefined,
    categoryId: categoryId || undefined,
  });

  const items = data?.items ?? [];

  return (
    <div className="page stack">
      <div className="spread">
        <h1>{t('inventory.title')}</h1>
        <div className="row">
          <Link className="chip" href="/partner/inventory/settings">
            {t('inventory.settings')}
          </Link>
          <Link className="btn btn-small" href="/partner/inventory/new">
            {t('inventory.add')}
          </Link>
        </div>
      </div>

      <form className="row" onSubmit={(e) => e.preventDefault()} role="search">
        <label className="field grow">
          {t('inventory.search')}
          <input type="search" placeholder={t('inventory.searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label className="field grow">
          {t('inventory.category')}
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">{t('inventory.all')}</option>
            {(categories?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameEn}
              </option>
            ))}
          </select>
        </label>
      </form>

      {loading && <RowsSkeleton count={4} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {/* A search that found nothing is a different situation from an empty stock list, and says so. */}
      {!loading && items.length === 0 && (
        <EmptyState
          icon={q.trim() || categoryId ? '🔍' : '📦'}
          compact
          title={q.trim() || categoryId ? t('inventory.emptySearch') : t('inventory.emptyTitle')}
          body={!q.trim() && !categoryId ? t('inventory.emptyBody') : undefined}
        />
      )}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {items.map((item) => (
          <li key={item.id} className="card spread">
            <div className="grow stack" style={{ gap: '0.25rem' }}>
              <strong>
                <Link href={`/partner/inventory/${item.id}`}>{item.name}</Link>
              </strong>
              <span className="small price">
                {t(item.rentPer === 'day' ? 'inventory.pricePerDay' : 'inventory.pricePer', { price: rupees(item.rentPaise), unit: item.unit })}
              </span>
              <span className="tiny muted">
                {t('inventory.stockLine', { free: item.availableNow ?? 0, total: item.totalQty, unit: item.unit })}
                {item.repairQty > 0 ? ` · ${t('inventory.inRepair', { n: item.repairQty })}` : ''}
                {item.openBookings ? ` · ${t('inventory.openBookings', { count: item.openBookings })}` : ''}
              </span>
            </div>
            {!item.isActive && <span className="badge badge-neutral">{t('inventory.hidden')}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
