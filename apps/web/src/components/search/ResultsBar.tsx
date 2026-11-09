'use client';

// The search that produced the page, pinned to the top of it. A customer twelve rows down who
// wants photographers instead of DJs should not have to scroll back to the hero to say so.
//
// It is the same search as the card on the landing page, in one row: the service, the words, and
// the button. It submits as a plain GET, so it works with JavaScript switched off; the service is
// part of the path of the page it opens, which is why changing it changes page.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category } from '@eventseva/app-shared';
import { searchHref } from '@/components/ServiceSearchCard';
import { useRouter } from 'next/navigation';

export function ResultsBar({ categories, category, q }: { categories: Category[]; category: Category | null; q: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [slug, setSlug] = useState(category?.slug ?? '');
  const [text, setText] = useState(q);

  return (
    <div className="results-bar">
      <form
        className="results-bar-inner"
        onSubmit={(e) => {
          e.preventDefault();
          router.push(searchHref(slug, text));
        }}
      >
        <label className="results-bar-field">
          <span>
            <span aria-hidden="true">🧰</span> {t('web.search.service')}
          </span>
          <select value={slug} onChange={(e) => setSlug(e.target.value)} aria-label={t('web.search.service')}>
            <option value="">{t('web.search.anyService')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <label className="results-bar-field" style={{ flex: '2 1 14rem' }}>
          <span>
            <span aria-hidden="true">🔍</span> {t('web.search.need')}
          </span>
          <input
            type="search"
            autoComplete="off"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('home.searchPlaceholder')}
            aria-label={t('web.search.need')}
          />
        </label>

        {/* Not a control. EventSeva serves one city, and a picker with one option would be a dead
            button — so this is stated as the fact it is. */}
        <div className="results-bar-field" style={{ flex: '0 1 9rem' }}>
          <span>
            <span aria-hidden="true">📍</span> {t('web.search.where')}
          </span>
          <span className="results-bar-value">{t('web.hero.place')}</span>
        </div>

        <button className="btn" type="submit">
          {t('web.search.go')}
        </button>
      </form>
    </div>
  );
}
