'use client';

// One vendor in a list. The whole card is the link, but only the name is the link's text, so a
// screen reader reading the links on a page hears the vendor names rather than "read more" twelve
// times (the rating and price are inside the card, announced when the card itself is read).
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { rupees, type VendorCard as Card } from '@eventseva/app-shared';
import { Photo } from './Photo';

export function VendorCard({ vendor, priority }: { vendor: Card; priority?: boolean }) {
  const { t } = useTranslation();
  return (
    <article className="card stack">
      <Photo media={vendor.cover} alt={t('web.a11y.vendorPhoto', { name: vendor.businessName })} width={320} height={240} priority={priority} />
      <div className="stack" style={{ gap: '0.25rem' }}>
        <h3>
          <Link href={`/vendors/${vendor.id}`}>{vendor.businessName}</Link>
        </h3>
        <p className="small muted">
          {vendor.category.name}
          {vendor.area ? ` · ${vendor.area}` : ''}
          {typeof vendor.distanceKm === 'number' ? ` · ${vendor.distanceKm} km` : ''}
        </p>
      </div>
      <div className="spread">
        <span className="small">
          {vendor.ratingCount > 0 ? (
            <>
              <span aria-hidden="true">★</span> {vendor.ratingAvg.toFixed(1)}{' '}
              <span className="muted">({t('vendor.reviewCount', { count: vendor.ratingCount })})</span>
            </>
          ) : (
            <span className="muted">{t('vendor.noReviews')}</span>
          )}
        </span>
        {vendor.startingPricePaise !== null && (
          <span className="price small">{t('vendor.from', { price: rupees(vendor.startingPricePaise) })}</span>
        )}
      </div>
      {vendor.isFeatured && <span className="badge badge-neutral">{t('vendor.featured')}</span>}
    </article>
  );
}
