import { PartnerBookingDetail } from './PartnerBookingDetail';

export default async function PartnerBookingPage({ params }: PageProps<'/partner/bookings/[id]'>) {
  const { id } = await params;
  return <PartnerBookingDetail bookingId={id} />;
}
