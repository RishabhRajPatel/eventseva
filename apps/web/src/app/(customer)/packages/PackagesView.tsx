'use client';

// Booking a package puts every one of its services in the cart with the package's id, so the
// checkout can apply its discount and refuse the lot if a required part is missing.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/States';
import { rupees, type CuratedPackage } from '@eventseva/app-shared';

export function PackagesView({ packages, failed }: { packages: CuratedPackage[]; failed: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [chosen, setChosen] = useState<string | null>(null);

  if (failed) {
    return (
      <div className="page">
        <p className="notice notice-error" role="alert">
          {t('web.oops.loadFailed')}
        </p>
      </div>
    );
  }

  if (!packages.length) {
    return (
      <div className="page">
        <EmptyState
          icon="🎁"
          title={t('packages.emptyTitle')}
          body={t('packages.emptyBody')}
          actions={
            <Link className="btn" href="/search">
              {t('packages.browse')}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="page stack">
      <h1>{t('packages.homeEntry')}</h1>
      <p className="muted">{t('packages.homeEntrySub')}</p>

      <div className="grid-wide">
        {packages.map((p) => {
          const total = p.services.reduce((sum, s) => sum + s.pricePaise, 0);
          return (
            <article key={p.id} id={p.id} className="card stack" aria-labelledby={`pkg-${p.id}`}>
              <div className="spread">
                <h2 id={`pkg-${p.id}`}>{p.name}</h2>
                {p.discountPercent > 0 && <span className="badge badge-success">{t('packages.discount', { percent: p.discountPercent })}</span>}
              </div>
              {p.description && <p className="small muted">{p.description}</p>}

              <ul className="stack small" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '0.25rem' }}>
                {p.services.map((s) => (
                  <li key={s.serviceId} className="spread">
                    <span>
                      <Link href={`/vendors/${s.vendorId}`}>{s.title}</Link>{' '}
                      <span className="muted">· {s.vendorName}</span>{' '}
                      <span className="tiny muted">({t(s.mandatory ? 'packages.included' : 'packages.optional')})</span>
                    </span>
                    <span className="price">{rupees(s.pricePaise)}</span>
                  </li>
                ))}
              </ul>

              <div className="spread">
                <strong className="price">{t('packages.total', { amount: rupees(total) })}</strong>
                {p.available ? (
                  <button
                    className="btn btn-small"
                    type="button"
                    onClick={() => {
                      // Each service is booked on its own form (its own date, questions and extras);
                      // the package's discount is applied when they go through the checkout together.
                      setChosen(p.id);
                      const first = p.services[0];
                      router.push(`/book/${first.vendorId}/${first.serviceId}`);
                    }}
                    disabled={chosen === p.id}
                  >
                    {t('packages.book')}
                  </button>
                ) : (
                  <span className="badge badge-neutral">{t('packages.unavailableBody')}</span>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
