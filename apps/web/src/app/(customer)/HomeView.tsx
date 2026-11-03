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
    <section className="stack" aria-labelledby="offers-heading">
      <h2 id="offers-heading">{t('offers.title')}</h2>
      <p className="small muted">{t('offers.useAtPayment')}</p>
      <ul className="chips" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {offers.map((o) => (
          <li key={o.code} className="chip" style={{ cursor: 'default' }}>
            <strong>{o.code}</strong> · {o.summary}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HomeView({ categories, featured, packages, offers }: { categories: Category[]; featured: Card[]; packages: CuratedPackage[]; offers: Offer[] }) {
  const { t } = useTranslation();
  const bookable = packages.filter((p) => p.available).slice(0, 3);

  return (
    <div className="page stack" style={{ gap: '2.5rem' }}>
      <section className="stack" style={{ gap: '1rem' }}>
        <h1>{t('web.hero.title')}</h1>
        <p className="muted" style={{ maxWidth: '44rem' }}>
          {t('web.hero.subtitle')}
        </p>
        <div className="row">
          <Link className="btn" href="/search">
            {t('web.hero.cta')}
          </Link>
          <Link className="btn btn-secondary" href="/packages">
            {t('web.hero.ctaPackages')}
          </Link>
        </div>
      </section>

      <Offers offers={offers} />

      <section className="stack" aria-labelledby="categories-heading">
        <h2 id="categories-heading">{t('web.home.categories')}</h2>
        {categories.length === 0 ? (
          <p className="muted">{t('web.home.noCategories')}</p>
        ) : (
          <div className="grid">
            {categories.map((c) => (
              <Link key={c.id} className="card row" href={`/search?category=${encodeURIComponent(c.slug)}`} style={{ textDecoration: 'none' }}>
                <CategoryIcon icon={c.icon} />
                <span className="grow">
                  <strong>{c.name}</strong>
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {featured.length > 0 && (
        <section className="stack" aria-labelledby="featured-heading">
          <h2 id="featured-heading">{t('web.home.featured')}</h2>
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
