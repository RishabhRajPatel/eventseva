'use client';

// The home page's search: the service strip over the search card, in the pattern of the booking
// sites. Both halves are shared with the service pages (`/services/<slug>`), which are the same
// two pieces with one service already chosen — so the home page and a service page are the same
// search, not two of them.
import { useTranslation } from 'react-i18next';
import type { Category, Offer } from '@eventseva/app-shared';
import { CategoryNav } from '@/components/CategoryNav';
import { ServiceSearchCard } from '@/components/ServiceSearchCard';

export function SearchHero({ categories, offers }: { categories: Category[]; offers: Offer[] }) {
  const { t } = useTranslation();

  return (
    <div className="sx-outer">
      <CategoryNav categories={categories} />
      <ServiceSearchCard categories={categories} offers={offers} title={t('web.hero.title')} subtitle={t('web.hero.subtitle')} />
    </div>
  );
}
