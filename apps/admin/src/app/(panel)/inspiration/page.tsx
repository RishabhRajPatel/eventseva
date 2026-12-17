import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { InspirationView } from './InspirationView';

export const metadata: Metadata = { title: 'Inspiration' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function InspirationPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <InspirationView />
    </Suspense>
  );
}
