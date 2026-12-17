import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { CommissionView } from './CommissionView';

export const metadata: Metadata = { title: 'Commission rates' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function CommissionPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CommissionView />
    </Suspense>
  );
}
