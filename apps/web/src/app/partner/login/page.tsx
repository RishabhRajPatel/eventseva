import { Suspense } from 'react';
import { PartnerLoginView } from './PartnerLoginView';

export default function PartnerLoginPage() {
  // useSearchParams needs a boundary; the form is useful before the query string is read.
  return (
    <Suspense>
      <PartnerLoginView />
    </Suspense>
  );
}
