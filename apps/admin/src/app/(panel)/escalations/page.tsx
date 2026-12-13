import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui';
import { EscalationsView } from './EscalationsView';

export const metadata: Metadata = { title: 'Damage escalations' };

// Rendered only in the browser (see ../layout.tsx), so not validated for instant navigation.
export const instant = false;

export default function EscalationsPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <EscalationsView />
    </Suspense>
  );
}
