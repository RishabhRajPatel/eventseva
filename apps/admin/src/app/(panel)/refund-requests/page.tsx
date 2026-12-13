import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { RefundRequestsView } from './RefundRequestsView';

export const metadata: Metadata = { title: 'Refund requests' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function RefundRequestsPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <RefundRequestsView />
    </Suspense>
  );
}
