// A picture for a category tile. Admins add categories without a code change, so the icon is
// whatever `CATEGORY_ICONS` name the admin picked — anything unknown falls back to 'other' rather
// than leaving a hole in the row.
import { CATEGORY_ICONS } from '@eventseva/core';

/** Deliberately plain: an emoji needs no sprite sheet, no extra request and no dark-mode variant. */
const GLYPH: Record<(typeof CATEGORY_ICONS)[number], string> = {
  dj: '🎧',
  decor: '🎀',
  catering: '🍲',
  bartan: '🍽️',
  tent: '⛺',
  planner: '📋',
  camera: '📷',
  hall: '🏛️',
  halwai: '🍮',
  band: '🥁',
  car: '🚗',
  hotel: '🛏️',
  bartender: '🍹',
  makeup: '💄',
  other: '✨',
};

const known = (icon: string): keyof typeof GLYPH => ((CATEGORY_ICONS as readonly string[]).includes(icon) ? icon : 'other') as keyof typeof GLYPH;

/** Decorative: the category's name is right next to it, so the icon itself is hidden from readers. */
export function CategoryIcon({ icon }: { icon: string }) {
  return (
    <span aria-hidden="true" style={{ fontSize: '1.75rem', lineHeight: 1 }}>
      {GLYPH[known(icon)]}
    </span>
  );
}
