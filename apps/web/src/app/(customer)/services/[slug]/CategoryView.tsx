'use client';

// One service's own page: the same strip and search card as the home page, with this service
// already chosen, and the vendors who offer it underneath. Searching from here opens this
// service's results page.
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import type { Category, Offer, VendorCard as Card } from '@eventseva/app-shared';
import { CategoryNav } from '@/components/CategoryNav';
import { ServiceSearchCard } from '@/components/ServiceSearchCard';
import { EmptyState } from '@/components/States';
import { VendorCard } from '@/components/VendorCard';

interface Props {
  categories: Category[];
  category: Category;
  offers: Offer[];
  vendors: Card[];
  hasMore: boolean;
  failed: boolean;
}

export function CategoryView({ categories, category, offers, vendors, hasMore, failed }: Props) {
  const { t } = useTranslation();
  const name = category.name;
  const all = `/services/${encodeURIComponent(category.slug)}/search`;

  return (
    <div style={{ paddingBottom: '4rem' }}>
      <div className="sx-outer">
        <CategoryNav categories={categories} active={category.slug} />
        <ServiceSearchCard
          categories={categories}
          offers={offers}
          category={category}
          title={t('web.services.heading', { name })}
          subtitle={t('web.services.lead', { name })}
        />
      </div>

      <div className="page stack" style={{ gap: '2.5rem' }}>
        <section className="stack" aria-labelledby="service-vendors">
          <div className="section-head">
            <h2 id="service-vendors">{t('web.services.top', { name })}</h2>
            {/* Only offered when there is more to see than this row: a "see all" that opens the
                same vendors again would be a link that goes nowhere new. */}
            {hasMore && <Link href={all}>{t('home.seeAll')}</Link>}
          </div>

          {failed ? (
            <p className="notice notice-error" role="alert">
              {t('web.oops.loadFailed')}
            </p>
          ) : vendors.length === 0 ? (
            <EmptyState
              icon="🔍"
              title={t('web.services.emptyTitle', { name })}
              body={t('web.services.emptyBody')}
              actions={
                <Link className="btn" href="/search">
                  {t('web.services.browseAll')}
                </Link>
              }
            />
          ) : (
            <div className="grid">
              {vendors.map((v, i) => (
                <VendorCard key={v.id} vendor={v} priority={i < 4} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
