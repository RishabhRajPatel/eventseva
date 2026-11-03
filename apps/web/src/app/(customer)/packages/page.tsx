// EventSeva's own packages: a set of services, often from several vendors, booked together. The
// server marks one `available: false` when any part can no longer be booked, and the checkout
// refuses a package that is missing a required service — so this page offers only whole packages.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getPackages, optionalCatalogue } from '@/lib/server/catalogue';
import { PackagesView } from './PackagesView';

export const metadata: Metadata = {
  title: 'Packages',
  description: 'Tent, DJ and catering booked together: EventSeva packages for weddings, birthdays and pujas in Prayagraj.',
};

export default async function PackagesPage() {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  const packages = await optionalCatalogue(getPackages(lang));
  return <PackagesView packages={packages?.items ?? []} failed={packages === null} />;
}
