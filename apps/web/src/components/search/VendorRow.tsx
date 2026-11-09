'use client';

// One vendor in a results list: the photo, who they are and what they say about themselves on the
// left, and what it would cost on the right. Wider than the card the home page's rails use,
// because a results page has one column to spend and a decision to support — the same vendor in a
// rail is a glance, here it is a comparison.
//
// Every line is something the vendor or their customers put there. There is no "open now", no
// distance and no tag cloud, because the catalogue holds no such thing for a vendor; a row with
// four invented badges would compare better and mean less.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { rupees, type VendorCard as Card } from '@eventseva/app-shared';
import { Photo } from '@/components/Photo';

export function VendorRow({ vendor, priority }: { vendor: Card; priority?: boolean }) {
  const { t } = useTranslation();
  const to = `/vendors/${vendor.id}`;

  return (
    <article className="vrow">
      <div className="vrow-photo">
        <Photo media={vendor.cover} alt={t('web.a11y.vendorPhoto', { name: vendor.businessName })} width={320} height={215} priority={priority} />
        {vendor.isFeatured && <span className="vrow-flag">{t('vendor.featured')}</span>}
      </div>

      <div className="vrow-body">
        {/* The name is the link's text, so a screen reader reading the page's links hears the
            vendors rather than "view details" twenty times. */}
        <h3 className="vrow-name">
          <Link href={to}>{vendor.businessName}</Link>
        </h3>
        {vendor.area && (
          <p className="small muted vrow-where">
            <span aria-hidden="true">📍</span> {vendor.area}
          </p>
        )}
        <p className="small vrow-kind">
          <Link href={`/services/${encodeURIComponent(vendor.category.slug)}`}>{vendor.category.name}</Link>
        </p>
        {vendor.about && <p className="small muted vrow-about">{vendor.about}</p>}
        {typeof vendor.serviceRadiusKm === 'number' && (
          <p className="vrow-tags">
            <span className="tag">{t('web.find.travels', { km: vendor.serviceRadiusKm })}</span>
          </p>
        )}
      </div>

      <div className="vrow-side">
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
        {/* A vendor who has published no price shows none, rather than a "from ₹0" that is not true. */}
        {vendor.startingPricePaise !== null && (
          <span className="vrow-price price">{t('vendor.from', { price: rupees(vendor.startingPricePaise) })}</span>
        )}
        <Link className="btn btn-small" href={to}>
          {t('web.find.viewDetails')}
        </Link>
      </div>
    </article>
  );
}
