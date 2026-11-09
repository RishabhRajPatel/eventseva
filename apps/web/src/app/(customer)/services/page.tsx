// The index of services. Every service has its own page; this is the list of them, and the one
// page a crawler can follow to find all of them.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { getCategories, optionalCatalogue } from '@/lib/server/catalogue';
import { ServicesView } from './ServicesView';

export const metadata: Metadata = {
  title: 'Event services in Prayagraj',
  description: 'Every service EventSeva lists in Prayagraj — halls, DJs, cooks, decorators, photographers, tents and more. Open one to see its vendors.',
  alternates: { canonical: '/services' },
};

export default async function ServicesPage() {
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);
  const categories = await optionalCatalogue(getCategories(lang));
  return <ServicesView categories={categories?.items ?? []} failed={categories === null} />;
}
