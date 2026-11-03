'use client';

// The vendor page. What can be booked depends on how the category works, and that comes from the
// server: `engineServiceCount` for services booked by time or quantity, `services` / `packages` for
// the classic day-and-slot ones, `rentalItemCount` for things on rent. Nothing here is per-category
// code — a category an admin adds tomorrow lands in whichever of these the server puts it in.
import Link from 'next/link';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDay, rupees, type PublicEngineService, type Review, type VendorDetail } from '@eventseva/app-shared';
import { Photo } from '@/components/Photo';

function Stars({ avg, count }: { avg: number; count: number }) {
  const { t } = useTranslation();
  if (!count) return <span className="muted small">{t('vendor.noReviews')}</span>;
  return (
    <span className="small">
      <span aria-hidden="true">★</span> {avg.toFixed(1)} <span className="muted">({t('vendor.reviewCount', { count })})</span>
    </span>
  );
}

function Gallery({ vendor }: { vendor: VendorDetail }) {
  const { t } = useTranslation();
  const photos = vendor.media.filter((m) => m.type === 'photo');
  const [open, setOpen] = useState(0);
  if (!photos.length) return null;
  return (
    <section className="stack" aria-label={t('web.a11y.vendorPhoto', { name: vendor.businessName })}>
      <Photo
        media={photos[open]}
        alt={t('vendor.photoOf', { n: open + 1, total: photos.length })}
        width={760}
        className="thumb thumb-wide"
        priority
        sizes="(max-width: 60rem) 100vw, 46rem"
      />
      {photos.length > 1 && (
        <div className="row" role="tablist" aria-label={t('web.a11y.vendorPhoto', { name: vendor.businessName })}>
          {photos.map((m, i) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={i === open}
              className={`chip${i === open ? ' selected' : ''}`}
              onClick={() => setOpen(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** One thing that can be booked, whichever kind it is. */
function Bookable({ title, subtitle, price, href, cta }: { title: string; subtitle?: string | null; price?: string; href: string; cta: string }) {
  return (
    <article className="card-flat spread">
      <div className="grow">
        <strong>{title}</strong>
        {subtitle && <p className="small muted">{subtitle}</p>}
        {price && <p className="price small">{price}</p>}
      </div>
      <Link className="btn btn-small" href={href}>
        {cta}
      </Link>
    </article>
  );
}

export function VendorView({ vendor, services, reviews }: { vendor: VendorDetail; services: PublicEngineService[]; reviews: Review[] }) {
  const { t } = useTranslation();
  const where = [vendor.area, vendor.city.name].filter(Boolean).join(' · ');

  return (
    <div className="page with-aside">
      <div className="stack" style={{ gap: '2rem' }}>
        <header className="stack" style={{ gap: '0.5rem' }}>
          <h1>{vendor.businessName}</h1>
          <p className="muted">
            {vendor.category.name}
            {where ? ` · ${where}` : ''}
          </p>
          <Stars avg={vendor.rating.avg} count={vendor.rating.count} />
        </header>

        <Gallery vendor={vendor} />

        {vendor.about && (
          <section className="stack" aria-labelledby="about-heading">
            <h2 id="about-heading">{t('vendor.about')}</h2>
            <p>{vendor.about}</p>
          </section>
        )}

        <section className="stack" aria-labelledby="services-heading">
          <h2 id="services-heading">{t('vendor.services')}</h2>

          {/* Booked by time or quantity: the dynamic form asks whatever this service is set up to ask. */}
          {services.map((s) => (
            <Bookable
              key={s.id}
              title={s.title}
              subtitle={s.description}
              price={s.pricing.model === 'quote' ? t('engineBook.quotePrice') : rupees(s.pricing.ratePaise)}
              href={`/book/${vendor.id}/${s.id}`}
              cta={t('vendor.book')}
            />
          ))}

          {/* The classic day-and-slot services and the vendor's own packages. */}
          {vendor.services
            .filter((s) => s.isActive)
            .map((s) => (
              <Bookable
                key={s.id}
                title={s.title}
                subtitle={s.description}
                price={`${rupees(s.pricePaise)} / ${t(`units.${s.unit}` as 'units.per_event')}`}
                href={`/book/${vendor.id}/slot?serviceId=${s.id}`}
                cta={t('vendor.book')}
              />
            ))}

          {vendor.packages
            .filter((p) => p.isActive)
            .map((p) => (
              <Bookable
                key={p.id}
                title={p.title}
                subtitle={p.items.join(' · ')}
                price={rupees(p.pricePaise)}
                href={`/book/${vendor.id}/slot?packageId=${p.id}`}
                cta={t('vendor.book')}
              />
            ))}

          {vendor.rentalItemCount > 0 && (
            <Bookable
              title={t('rent.title')}
              subtitle={t('rent.itemsAvailable', { count: vendor.rentalItemCount })}
              href={`/rent/${vendor.id}`}
              cta={t('rent.open')}
            />
          )}

          {services.length === 0 && vendor.services.length === 0 && vendor.packages.length === 0 && vendor.rentalItemCount === 0 && (
            <p className="muted">{t('vendor.noItems')}</p>
          )}
        </section>

        <section className="stack" aria-labelledby="reviews-heading">
          <h2 id="reviews-heading">{t('vendor.reviews')}</h2>
          {reviews.length === 0 ? (
            <p className="muted">{t('vendor.noReviewsBody')}</p>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {reviews.map((r) => (
                <li key={r.id} className="card-flat stack">
                  <div className="spread">
                    <strong>{r.customerName}</strong>
                    <span className="small">
                      <span aria-hidden="true">★</span> {r.rating}
                    </span>
                  </div>
                  {r.comment && <p className="small">{r.comment}</p>}
                  <p className="tiny muted">{formatDay(r.createdAt.slice(0, 10))}</p>
                  {r.vendorReply && (
                    <p className="small">
                      <strong>{t('vendor.reply')}:</strong> {r.vendorReply}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <aside className="aside card stack">
        <h2>{vendor.businessName}</h2>
        <Stars avg={vendor.rating.avg} count={vendor.rating.count} />
        {vendor.serviceRadiusKm !== null && <p className="small muted">{t('web.vendor.travels', { km: vendor.serviceRadiusKm })}</p>}
        <Link className="btn btn-block" href="#services-heading">
          {t('vendor.book')}
        </Link>
      </aside>
    </div>
  );
}
