// Booking one service. The service's own configuration — how it is priced, what it asks, when it
// works, which plans it offers — is loaded here and handed to the form, which draws itself from it.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { CatalogueError, getVendor, getVendorServices } from '@/lib/server/catalogue';
import { BookView } from './BookView';

export const metadata: Metadata = {
  // A booking form is for one customer and one date; there is nothing here to index.
  robots: { index: false, follow: false },
};

export default async function BookPage({ params }: PageProps<'/book/[vendorId]/[serviceId]'>) {
  const { vendorId, serviceId } = await params;
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);

  let vendorName: string;
  let service;
  try {
    const [vendor, services] = await Promise.all([getVendor(lang, vendorId), getVendorServices(lang, vendorId)]);
    vendorName = vendor.businessName;
    service = services.items.find((s) => s.id === serviceId);
  } catch (e) {
    if (e instanceof CatalogueError && e.status === 404) notFound();
    throw e;
  }
  if (!service) notFound();

  return <BookView vendorId={vendorId} vendorName={vendorName} service={service} lang={lang} />;
}
