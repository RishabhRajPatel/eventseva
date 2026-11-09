// What every service page needs first: the published categories, and which of them this page is
// about. The slug is matched against the catalogue rather than against a list in the code — an
// admin adds a service without a code change, and a slug nobody has published is a missing page.
import type { Category } from '@eventseva/app-shared';
import type { Language } from '@eventseva/core';
import { getCategories, optionalCatalogue } from '@/lib/server/catalogue';

export interface Service {
  categories: Category[];
  category: Category;
}

/**
 * `null` when no such service is published — a 404. `'unavailable'` when the catalogue itself could
 * not be read, which is an outage and must not be reported to a crawler as a page that is gone.
 */
export async function loadService(lang: Language, slug: string): Promise<Service | null | 'unavailable'> {
  const categories = await optionalCatalogue(getCategories(lang));
  if (!categories) return 'unavailable';
  const category = categories.items.find((c) => c.slug === slug);
  return category ? { categories: categories.items, category } : null;
}
