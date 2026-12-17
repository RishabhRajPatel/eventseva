import type { Metadata } from 'next';
import { CheckoutView } from './CheckoutView';

export const metadata: Metadata = {
  title: 'Your booking requests',
  robots: { index: false, follow: false },
};

export default async function CheckoutPage({ params }: PageProps<'/checkout/[id]'>) {
  const { id } = await params;
  return <CheckoutView checkoutId={id} />;
}
