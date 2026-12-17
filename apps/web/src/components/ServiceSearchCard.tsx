'use client';

// The search card, in the pattern of the booking sites: one card where each cell is a small label
// over a large value, then a single pill button overlapping the card's bottom edge.
//
// The same card serves the home page and every service page; what differs is the heading and where
// the service select starts. The service itself is part of the path of the page the search opens
// (`/services/<slug>/search`), so a result list is a page about that service rather than a query
// string that happens to filter one.
//
// What it does NOT do is offer fields that go nowhere. The vendor search reads a category and a
// text query and nothing else — no date, no guest count, no city — so those are the cells here. A
// cell that looked like a control and changed no results would be worse than one less cell.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, Offer } from '@eventseva/app-shared';

interface Props {
  categories: Category[];
  offers: Offer[];
  /** The page's own heading. It is the page's `h1`, so each page gives its real title. */
  title: string;
  subtitle: string;
  /** The service this page is about, when it has one: the select starts there. */
  category?: Category | null;
  /** What was searched for to reach this page, so the card shows the search it is the result of. */
  q?: string;
}

/** Where a search for this service goes. The all-services list keeps its own URL. */
export const searchHref = (slug: string, q: string) => {
  const text = q.trim();
  const query = text ? `?q=${encodeURIComponent(text)}` : '';
  return slug ? `/services/${encodeURIComponent(slug)}/search${query}` : `/search${query}`;
};

export function ServiceSearchCard({ categories, offers, title, subtitle, category = null, q: asked = '' }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const [slug, setSlug] = useState(category?.slug ?? '');
  const [q, setQ] = useState(asked);

  const chosen = categories.find((c) => c.slug === slug);

  return (
    <form
      className="sx-card"
      onSubmit={(e) => {
        e.preventDefault();
        router.push(searchHref(slug, q));
      }}
    >
      {/* The page's one heading. The booking-site pattern has no banner headline, but a page
          still needs an h1 — and it should be the real title, not a hidden stand-in. */}
      <div className="sx-kinds">
        <h1 className="sx-lead">{title}</h1>
        <p className="small muted">{subtitle}</p>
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
            autoComplete="off"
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
  );
}
