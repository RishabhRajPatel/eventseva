'use client';

// The filters and the results. The form submits as a plain GET to this same page, so filtering
// works without JavaScript and every result list has its own URL; the chips below are links to the
// same URLs rather than buttons that only change state in the browser.
import Link from 'next/link';
import { EmptyState } from '@/components/States';
import { useTranslation } from 'react-i18next';
import type { Category, VendorCard as Card } from '@eventseva/app-shared';
import { VendorCard } from '@/components/VendorCard';

interface Props {
  categories: Category[];
  vendors: Card[];
  hasMore: boolean;
  failed: boolean;
  category: string;
  q: string;
  page: number;
}

const href = (params: { category?: string; q?: string; page?: number }) => {
  const s = new URLSearchParams();
  if (params.category) s.set('category', params.category);
  if (params.q) s.set('q', params.q);
  if (params.page && params.page > 1) s.set('page', String(params.page));
  const qs = s.toString();
  return `/search${qs ? `?${qs}` : ''}`;
};

export function SearchView({ categories, vendors, hasMore, failed, category, q, page }: Props) {
  const { t } = useTranslation();
  const filtered = Boolean(category || q);

  return (
    <div className="page with-aside">
      <div className="stack">
        <div className="spread">
          <h1>{categories.find((c) => c.slug === category)?.name ?? t('web.find.heading')}</h1>
          {vendors.length > 0 && <p className="small muted">{t('web.find.results', { count: vendors.length })}</p>}
        </div>

        {failed ? (
          <p className="notice notice-error" role="alert">
            {t('web.oops.loadFailed')}
          </p>
        ) : vendors.length === 0 ? (
          <EmptyState
            icon="🔍"
            title={t('search.emptyTitle')}
            body={t('search.emptyBody')}
            actions={
              filtered ? (
                <Link className="btn" href="/search">
                  {t('web.find.clear')}
                </Link>
              ) : null
            }
          />
        ) : (
          <div className="grid">
            {vendors.map((v, i) => (
              <VendorCard key={v.id} vendor={v} priority={i < 4} />
            ))}
          </div>
        )}

        {(page > 1 || hasMore) && (
          <nav className="row" aria-label={t('web.find.more')}>
            {page > 1 && (
              <Link className="btn btn-secondary" href={href({ category, q, page: page - 1 })} rel="prev">
                ←
              </Link>
            )}
            <span className="small muted">{page}</span>
            {hasMore && (
              <Link className="btn btn-secondary" href={href({ category, q, page: page + 1 })} rel="next">
                {t('web.find.more')}
              </Link>
            )}
          </nav>
        )}
      </div>

      <aside className="aside card stack" aria-label={t('web.find.filters')}>
        <h2>{t('web.find.filters')}</h2>
        <form className="stack" method="get" action="/search">
          <label className="field">
            {t('web.find.query')}
            <input type="search" name="q" defaultValue={q} placeholder={t('web.find.queryPlaceholder')} />
          </label>
          {/* The category chips below set this; keeping it here carries it through a text search. */}
          {category && <input type="hidden" name="category" value={category} />}
          <button className="btn" type="submit">
            {t('web.find.apply')}
          </button>
        </form>

        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small muted">{t('web.find.category')}</legend>
          <div className="chips">
            <Link className={`chip${category ? '' : ' selected'}`} href={href({ q })}>
              {t('web.find.allCategories')}
            </Link>
            {categories.map((c) => (
              <Link key={c.id} className={`chip${c.slug === category ? ' selected' : ''}`} href={href({ category: c.slug, q })}>
                {c.name}
              </Link>
            ))}
          </div>
        </fieldset>

        {filtered && (
          <Link className="btn btn-secondary btn-small" href="/search">
            {t('web.find.clear')}
          </Link>
        )}
      </aside>
    </div>
  );
}
