'use client';

// What this service's settings used to be. Every change to its price, rules, questions, plans or
// event types raises its version and is kept — so a vendor can see what they changed and when, and
// so can EventSeva when a customer asks why a booking cost what it did.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { EmptyState, RowsSkeleton } from '@/components/States';
import { formatDateTime, type ServiceConfigChange } from '@eventseva/app-shared';
import { usePartner } from '@/lib/use-partner';

export function HistoryView({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const { data, error, loading } = usePartner<{ items: ServiceConfigChange[] }>(`/v1/partner/engine-services/${serviceId}/history`);

  return (
    <div className="page page-read stack">
      <div className="spread">
        <h1>{t('serviceConfig.history')}</h1>
        <Link className="chip" href={`/partner/services/${serviceId}`}>
          {t('common.back')}
        </Link>
      </div>

      {loading && <RowsSkeleton count={3} />}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {data?.items.length === 0 && <EmptyState icon="🕓" compact title={t('serviceConfig.historyEmpty')} />}

      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {(data?.items ?? []).map((change) => (
          <li key={change.version} className="card stack">
            <div className="spread">
              <strong>{t('serviceConfig.historyVersion', { n: change.version })}</strong>
              <span className="small muted">{formatDateTime(change.createdAt)}</span>
            </div>
            <div className="chips">
              {Object.keys(change.changes).map((what) => (
                <span key={what} className="chip" style={{ cursor: 'default' }}>
                  {t(`serviceConfig.changed.${what}` as 'serviceConfig.changed.pricing')}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
