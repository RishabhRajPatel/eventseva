import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { PerformanceView } from './PerformanceView';

export const metadata: Metadata = { title: 'Vendor performance' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <PerformanceView />
    </Suspense>
  );
}
