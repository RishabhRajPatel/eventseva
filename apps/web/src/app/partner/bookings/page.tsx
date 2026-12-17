import { Suspense } from 'react';
import { BookingsView } from './BookingsView';

export default function PartnerBookingsPage() {
  // useSearchParams (the ?show= tab) needs a boundary.
  return (
    <Suspense>
      <BookingsView />
    </Suspense>
  );
}
