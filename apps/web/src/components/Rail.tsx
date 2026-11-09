'use client';

// A shelf of cards with an arrow at each end.
//
// The row itself is the scroll container, so a touch screen swipes it and a keyboard tabs through
// the cards as it always could; the arrows are an extra way in for a mouse, not the only one. They
// hide themselves when there is nothing to scroll to, because an arrow that cannot do anything is
// worse than no arrow — and they are `aria-hidden` since everything they reach is already
// reachable without them.
import { useCallback, useEffect, useRef, useState } from 'react';

/** `label` is required: a shelf with no name is just "group" to a screen reader. */
export function Rail({ children, wide, label }: { children: React.ReactNode; wide?: boolean; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(true);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // A pixel of slack: scrollLeft is fractional once the page is zoomed.
    setAtStart(el.scrollLeft <= 1);
    setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
  }, []);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, children]);

  /** Just under a full view, so the card at the edge stays visible as a landmark. */
  const page = (direction: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.85, behavior: 'smooth' });
  };

  return (
    <div className="rail-wrap">
      {!atStart && (
        <button type="button" className="rail-arrow rail-arrow-start" onClick={() => page(-1)} aria-hidden="true" tabIndex={-1}>
          ‹
        </button>
      )}
      <div className={`rail${wide ? ' rail-wide' : ''}`} ref={ref} onScroll={measure} aria-label={label} role="group">
        {children}
      </div>
      {!atEnd && (
        <button type="button" className="rail-arrow rail-arrow-end" onClick={() => page(1)} aria-hidden="true" tabIndex={-1}>
          ›
        </button>
      )}
    </div>
  );
}
