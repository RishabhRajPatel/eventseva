// Renting things: tent, chairs, utensils, coolers. Quantities and dates, priced and held by the
// server — the catalogue says how many of each item are free for the dates asked for.
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { CatalogueError, getVendor } from '@/lib/server/catalogue';
import { RentView } from './RentView';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function RentPage({ params }: PageProps<'/rent/[vendorId]'>) {
  const { vendorId } = await params;
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);

  // Loaded before any JSX: `notFound()` works by throwing, so building the page inside a `try`
  // would catch Next's own control flow and turn a missing vendor into a server error.
  let vendor;
  try {
    vendor = await getVendor(lang, vendorId);
  } catch (e) {
    if (e instanceof CatalogueError && e.status === 404) notFound();
    throw e;
  }
  if (!vendor.rentalItemCount) notFound();

  return <RentView vendorId={vendorId} vendorName={vendor.businessName} />;
}
