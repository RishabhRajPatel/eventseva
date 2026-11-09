'use client';

// How the list is ordered, as a row of links. Each order is a URL, so it is shareable, it works
// without JavaScript, and the back button walks through the orders the customer tried.
//
// Only orders the database can actually do are here. "Nearest" is one of them, but it needs the
// venue's pin — the phone app has one, a browser does not — so it is not offered rather than
// offered and ignored.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SORT_LABEL_KEY, VENDOR_SORTS } from '@eventseva/app-shared';
import { filterHref, type VendorFilters } from '@/lib/vendor-query';

export function SortStrip({ base, filters }: { base: string; filters: VendorFilters }) {
  const { t } = useTranslation();
  const track = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  // The arrows are always on the strip — it is one control, and a row that grows an arrow only
  // sometimes reads as a different one each time — but they are only enabled when there is
  // somewhere to scroll to. Four orders fit on a desktop today; a fifth would not, and this needs
  // no change when that happens.
  //
  // Measured by the observer rather than during render: the width depends on layout, and the
  // callback runs after it rather than synchronously inside the effect.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setOverflowing(el.scrollWidth > el.clientWidth + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const nudge = (by: number) => track.current?.scrollBy({ left: by, behavior: 'smooth' });

  return (
    <nav className="sorts" aria-label={t('search.sort')}>
      <button type="button" className="sorts-arrow" disabled={!overflowing} onClick={() => nudge(-200)} aria-label={t('web.find.scrollBack')}>
        <span aria-hidden="true">‹</span>
      </button>

      <div className="sorts-track" ref={track}>
        {VENDOR_SORTS.map((s) => (
          <Link
            key={s}
            replace
            className={`sort${s === filters.sort ? ' selected' : ''}`}
            href={filterHref(base, filters, { sort: s })}
            aria-current={s === filters.sort ? 'true' : undefined}
          >
            {t(SORT_LABEL_KEY[s])}
          </Link>
        ))}
      </div>

      <button type="button" className="sorts-arrow" disabled={!overflowing} onClick={() => nudge(200)} aria-label={t('web.find.scrollOn')}>
        <span aria-hidden="true">›</span>
      </button>
    </nav>
  );
}
