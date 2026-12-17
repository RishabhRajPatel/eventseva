import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { BroadcastsView } from './BroadcastsView';

export const metadata: Metadata = { title: 'Announcements' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <BroadcastsView />
    </Suspense>
  );
}
