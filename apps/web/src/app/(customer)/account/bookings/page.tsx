import type { Metadata } from 'next';
import { BookingsView } from './BookingsView';

export const metadata: Metadata = {
  title: 'My bookings',
  robots: { index: false, follow: false },
};

export default function BookingsPage() {
  return <BookingsView />;
}
