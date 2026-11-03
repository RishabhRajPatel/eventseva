import type { Metadata } from 'next';
import { BookingDetail } from './BookingDetail';

export const metadata: Metadata = {
  title: 'Booking',
  robots: { index: false, follow: false },
};

export default async function BookingPage({ params }: PageProps<'/account/bookings/[id]'>) {
  const { id } = await params;
  return <BookingDetail bookingId={id} />;
}
