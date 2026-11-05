'use client';

// The home page's search, in the pattern of the booking sites: a category strip, then one card
// where each cell is a small label over a large value, then a single pill button overlapping the
// card's bottom edge.
//
// What it does NOT do is offer fields that go nowhere. /search reads `category` and `q` and
// nothing else — no date, no guest count, no city filter — so those are the fields here. A cell
// that looked like a control and changed no results would be worse than one less cell.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, Offer } from '@eventseva/app-shared';
import { CategoryIcon } from '@/components/CategoryIcon';

export function SearchHero({ categories, offers }: { categories: Category[]; offers: Offer[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [slug, setSlug] = useState('');
  const [q, setQ] = useState('');

  const chosen = categories.find((c) => c.slug === slug);

  function go() {
    const params = new URLSearchParams();
    if (slug) params.set('category', slug);
    if (q.trim()) params.set('q', q.trim());
    const query = params.toString();
    router.push(query ? `/search?${query}` : '/search');
  }

  return (
    <div className="sx-outer">
      <nav className="sx-nav" aria-label={t('home.services')}>
        {categories.map((c) => (
          <a key={c.id} className="sx-nav-cell" href={`/search?category=${encodeURIComponent(c.slug)}`}>
            <span className="sx-nav-icon">
              <CategoryIcon icon={c.icon} />
            </span>
            {c.name}
          </a>
        ))}
      </nav>

      <form
        className="sx-card"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        {/* The page's one heading. The booking-site pattern has no banner headline, but a page
            still needs an h1 — and it should be the real title, not a hidden stand-in. */}
        <div className="sx-kinds">
          <h1 className="sx-lead">{t('web.hero.title')}</h1>
          <p className="small muted">{t('web.hero.subtitle')}</p>
        </div>

        <div className="sx-fields">
          {/* A real <select>: no browser API can open one, so a hand-rolled chevron here would be
              a caret that does nothing. The native control is the honest one. */}
          <label className="sx-field">
            <span className="sx-label">{t('web.search.service')}</span>
            <select className="sx-select" value={slug} onChange={(e) => setSlug(e.target.value)} aria-label={t('web.search.service')}>
              <option value="">{t('web.search.anyService')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="sx-sub">{chosen ? chosen.name : t('web.search.anyServiceSub')}</span>
          </label>

          <label className="sx-field">
            <span className="sx-label">{t('web.search.need')}</span>
            <input
              className="sx-input"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('home.searchPlaceholder')}
              aria-label={t('web.search.need')}
            />
            <span className="sx-sub">{t('web.search.needSub')}</span>
          </label>

          {/* Not a control. EventSeva serves one city, and a picker with one option that filters
              nothing would be a dead button — so this is stated as the fact it is. */}
          <div className="sx-field" style={{ cursor: 'default' }}>
            <span className="sx-label">{t('web.search.where')}</span>
            <span className="sx-value">{t('web.hero.place')}</span>
            <span className="sx-sub">{t('web.search.whereSub')}</span>
          </div>
        </div>

        {offers.length > 0 && (
          <div className="sx-offers" aria-label={t('offers.title')}>
            {offers.map((o) => (
              <div key={o.code} className="sx-offer">
                <span className="sx-offer-title">{o.code}</span>
                <span className="sx-offer-sub">{o.summary}</span>
              </div>
            ))}
          </div>
        )}

        <button type="submit" className="sx-go">
          {t('web.search.go')}
        </button>
      </form>
    </div>
  );
}
