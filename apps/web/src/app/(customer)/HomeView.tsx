'use client';

// The home page's markup. It is a client component only so the text can be translated with the
// same i18next instance the rest of the site uses; all of its data came from the server.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category, CuratedPackage, Offer, VendorCard as Card } from '@eventseva/app-shared';
import { rupees } from '@eventseva/app-shared';
import { CategoryIcon } from '@/components/CategoryIcon';
import { VendorCard } from '@/components/VendorCard';

function Offers({ offers }: { offers: Offer[] }) {
  const { t } = useTranslation();
  if (!offers.length) return null;
  return (
    <section className="offer-card" aria-labelledby="offers-heading">
      <div className="stack" style={{ gap: '0.625rem', alignItems: 'flex-start' }}>
        <span className="offer-tag">{t('offers.title')}</span>
        <h2 id="offers-heading">{offers[0].summary}</h2>
        <p className="small">
          <strong>{offers[0].code}</strong> · {t('offers.useAtPayment')}
        </p>
      </div>
      <Link className="btn btn-ink" href="/search">
        {t('offers.view')}
      </Link>
    </section>
  );
}

export function HomeView({ categories, featured, packages, offers }: { categories: Category[]; featured: Card[]; packages: CuratedPackage[]; offers: Offer[] }) {
  const { t } = useTranslation();
  const bookable = packages.filter((p) => p.available).slice(0, 3);

  return (
    <div className="page stack" style={{ gap: '2.5rem' }}>
      {/* The royal block the boards open with: where you are, who you are, and the search. */}
      <section className="home-hero">
        <span className="home-place">
          <span aria-hidden="true">📍</span>
          {t('web.hero.place')}
        </span>
        <h1>{t('web.hero.title')}</h1>
        <Link className="home-search" href="/search">
          <span aria-hidden="true">🔍</span>
          <span className="grow muted">{t('home.searchPlaceholder')}</span>
        </Link>
      </section>

      <section className="stack" aria-labelledby="categories-heading">
        <h2 id="categories-heading">{t('home.services')}</h2>
        {categories.length === 0 ? (
          <p className="muted">{t('web.home.noCategories')}</p>
        ) : (
          <ul className="tiles">
            {categories.map((c) => (
              <li key={c.id}>
                <Link className="tile" href={`/search?category=${encodeURIComponent(c.slug)}`}>
                  <span className="tile-box">
                    <CategoryIcon icon={c.icon} />
                  </span>
                  {c.name}
                </Link>
              </li>
            ))}
            <li>
              <Link className="tile tile-more" href="/search">
                <span className="tile-box" aria-hidden="true">
                  ⋯
                </span>
                {t('home.more')}
              </Link>
            </li>
          </ul>
        )}
      </section>

      <Offers offers={offers} />

      {featured.length > 0 && (
        <section className="stack" aria-labelledby="featured-heading">
          <div className="section-head">
            <h2 id="featured-heading">{t('home.topVendors')}</h2>
            <Link href="/search">{t('home.seeAll')}</Link>
          </div>
          <div className="grid">
            {featured.map((v, i) => (
              <VendorCard key={v.id} vendor={v} priority={i < 4} />
            ))}
          </div>
        </section>
      )}

      {bookable.length > 0 && (
        <section className="stack" aria-labelledby="packages-heading">
          <h2 id="packages-heading">{t('web.home.packagesTitle')}</h2>
          <div className="grid-wide">
            {bookable.map((p) => {
              const total = p.services.reduce((sum, s) => sum + s.pricePaise, 0);
              return (
                <article key={p.id} className="card stack">
                  <h3>
                    <Link href={`/packages#${p.id}`}>{p.name}</Link>
                  </h3>
                  {p.description && <p className="small muted">{p.description}</p>}
                  <p className="small">{p.services.map((s) => s.title).join(' · ')}</p>
                  <div className="spread">
                    <span className="price">{t('packages.total', { amount: rupees(total) })}</span>
                    {p.discountPercent > 0 && <span className="badge badge-success">{t('packages.discount', { percent: p.discountPercent })}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className="stack" aria-labelledby="how-heading">
        <h2 id="how-heading">{t('web.home.howTitle')}</h2>
        <ol className="grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {([1, 2, 3] as const).map((n) => (
            <li key={n} className="card stack">
              <strong>
                {n}. {t(`web.home.step${n}` as 'web.home.step1')}
              </strong>
              <p className="small muted">{t(`web.home.step${n}Body` as 'web.home.step1Body')}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
