// The home page: what EventSeva does, the categories an admin has published, a few vendors and the
// curated packages. Rendered on the server, so it is in the HTML a search engine reads.
import { cookies } from 'next/headers';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getHome } from '@/lib/server/catalogue';
import { HomeView } from './HomeView';

export default async function HomePage() {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  const { categories, featured, packages, offers } = await getHome(lang);
  return <HomeView categories={categories} featured={featured} packages={packages} offers={offers} />;
}
