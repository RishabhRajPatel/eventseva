'use client';

// The home page's markup. It is a client component only so the text can be translated with the
// same i18next instance the rest of the site uses; all of its data came from the server.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category, CuratedPackage, Offer, VendorCard as Card } from '@eventseva/app-shared';
import { rupees } from '@eventseva/app-shared';
import { Rail } from '@/components/Rail';
import { SearchHero } from '@/components/SearchHero';
import { VendorCard } from '@/components/VendorCard';

export function HomeView({ categories, featured, packages, offers }: { categories: Category[]; featured: Card[]; packages: CuratedPackage[]; offers: Offer[] }) {
  const { t } = useTranslation();
  const bookable = packages.filter((p) => p.available).slice(0, 3);

  return (
    <div className="page stack" style={{ gap: '2.5rem' }}>
      <SearchHero categories={categories} offers={offers} />

      {featured.length > 0 && (
        <section className="panel" aria-labelledby="featured-heading">
          <div className="section-head">
            <h2 id="featured-heading">{t('home.topVendors')}</h2>
            <Link href="/search">{t('home.seeAll')}</Link>
          </div>
          <Rail label={t('home.topVendors')}>
            {featured.map((v, i) => (
              <VendorCard key={v.id} vendor={v} priority={i < 4} />
            ))}
          </Rail>
        </section>
      )}

      {bookable.length > 0 && (
        <section className="panel" aria-labelledby="packages-heading">
          <h2 id="packages-heading">{t('web.home.packagesTitle')}</h2>
          <Rail wide label={t('web.home.packagesTitle')}>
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
          </Rail>
        </section>
      )}

      <section className="panel" aria-labelledby="how-heading">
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
