'use client';

// Everything this vendor offers. Which kinds exist depends on the category, and the server says
// which: `GET /v1/partner/service-setup` answers with the booking type, so a `slot` vendor gets the
// day-and-slot services and packages, and everyone else gets the engine services. No list of
// categories is written down here — an admin can add one tomorrow.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { rupees, type EngineService, type OwnVendor, type ServiceSetup } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

function EngineServices() {
  const { t } = useTranslation();
  const { data, error, loading } = usePartner<{ items: EngineService[] }>('/v1/partner/engine-services');

  // Rows the shape of the service rows that replace them, so the page does not jump.
  if (loading) return <RowsSkeleton count={3} />;
  if (error) return <p className="notice notice-error" role="alert">{error}</p>;

  const items = data?.items ?? [];
  return (
    <section className="stack" aria-labelledby="engine-heading">
      <div className="spread">
        <h2 id="engine-heading">{t('engine.services')}</h2>
        <Link className="btn btn-small" href="/partner/services/new">
          {t('engine.addService')}
        </Link>
      </div>
      {items.length === 0 ? (
        <EmptyState
          icon="🛠️"
          compact
          title={t('engine.servicesEmpty')}
          actions={
            <Link className="btn" href="/partner/services/new">
              {t('engine.addService')}
            </Link>
          }
        />
      ) : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {items.map((s) => (
            <li key={s.id} className="card spread">
              <div className="grow stack" style={{ gap: '0.25rem' }}>
                <strong>
                  <Link href={`/partner/services/${s.id}`}>{s.title}</Link>
                </strong>
                <span className="small price">
                  {s.pricing.model === 'quote' ? t('engine.onRequest') : rupees(s.pricing.ratePaise)}
                  {s.plans?.length ? ` · ${t('serviceConfig.plans')}: ${s.plans.length}` : ''}
                </span>
                {s.disabledReason && <span className="badge badge-danger">{s.disabledReason}</span>}
              </div>
              {!s.isActive && <span className="badge badge-neutral">{t('inventory.hidden')}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The classic day-and-slot services and the vendor's own packages. */
function SlotServices({ vendor }: { vendor: OwnVendor }) {
  const { t } = useTranslation();
  return (
    <>
      <section className="stack" aria-labelledby="slot-heading">
        <div className="spread">
          <h2 id="slot-heading">{t('catalog.title')}</h2>
          <Link className="btn btn-small" href="/partner/services/slot/new">
            {t('catalog.newService')}
          </Link>
        </div>
        {vendor.services.length === 0 ? (
          <p className="muted">{t('catalog.empty')}</p>
        ) : (
          <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {vendor.services.map((s) => (
              <li key={s.id} className="card spread">
                <div className="grow stack" style={{ gap: '0.25rem' }}>
                  <strong>
                    <Link href={`/partner/services/slot/${s.id}`}>{s.title}</Link>
                  </strong>
                  <span className="small price">
                    {rupees(s.pricePaise)} / {t(`unit.${s.unit}` as 'unit.per_event')}
                  </span>
                </div>
                {!s.isActive && <span className="badge badge-neutral">{t('inventory.hidden')}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="stack" aria-labelledby="packages-heading">
        <div className="spread">
          <h2 id="packages-heading">{t('catalog.packageOf', { name: vendor.businessName })}</h2>
          <Link className="btn btn-small" href="/partner/services/package/new">
            {t('catalog.newPackage')}
          </Link>
        </div>
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {vendor.packages.map((p) => (
            <li key={p.id} className="card spread">
              <div className="grow stack" style={{ gap: '0.25rem' }}>
                <strong>
                  <Link href={`/partner/services/package/${p.id}`}>{p.title}</Link>
                </strong>
                <span className="small muted">{p.items.join(' · ')}</span>
              </div>
              <span className="price small">{rupees(p.pricePaise)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function ServicesView() {
  const { t } = useTranslation();
  const { data: setup, error, loading } = usePartner<ServiceSetup>('/v1/partner/service-setup');
  const { data: vendor } = usePartner<OwnVendor>('/v1/partner/vendor');

  // This gate fires before the inner list's, so it is the one a vendor actually sees first.
  if (loading) return <div className="page"><RowsSkeleton count={3} /></div>;
  if (error) {
    return (
      <div className="page">
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      </div>
    );
  }

  return (
    <div className="page stack" style={{ gap: '2rem' }}>
      <h1>{t('web.nav.services')}</h1>
      {setup?.bookingType === 'slot' && vendor ? <SlotServices vendor={vendor} /> : <EngineServices />}
      {setup?.bookingType === 'rental' && (
        <p className="notice notice-info">
          <Link href="/partner/inventory">{t('inventory.title')}</Link>
        </p>
      )}
    </div>
  );
}
