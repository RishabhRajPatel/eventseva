import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { RevenueView } from './RevenueView';

export const metadata: Metadata = { title: 'Revenue' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <RevenueView />
    </Suspense>
  );
}
