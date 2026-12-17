// The classic booking: one vendor, one day, one of three slots. Categories whose booking type is
// `slot` use this; everything priced by time or quantity goes through /book/[vendorId]/[serviceId].
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { LANGUAGE_COOKIE, languageFrom } from '@/i18n';
import { CatalogueError, getVendor } from '@/lib/server/catalogue';
import { SlotBookView } from './SlotBookView';

export const metadata: Metadata = { robots: { index: false, follow: false } };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SlotBookPage({ params, searchParams }: PageProps<'/book/[vendorId]/slot'>) {
  const { vendorId } = await params;
  const query = await searchParams;
  const lang = languageFrom((await cookies()).get(LANGUAGE_COOKIE)?.value);

  let vendor;
  try {
    vendor = await getVendor(lang, vendorId);
  } catch (e) {
    if (e instanceof CatalogueError && e.status === 404) notFound();
    throw e;
  }

  const serviceId = one(query.serviceId);
  const packageId = one(query.packageId);
  const service = serviceId ? vendor.services.find((s) => s.id === serviceId && s.isActive) : undefined;
  const bundle = packageId ? vendor.packages.find((p) => p.id === packageId && p.isActive) : undefined;
  if (!service && !bundle) notFound();

  return <SlotBookView vendor={vendor} service={service} vendorPackage={bundle} />;
}
