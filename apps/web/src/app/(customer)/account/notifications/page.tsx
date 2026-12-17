import type { Metadata } from 'next';
import { NotificationsView } from './NotificationsView';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function NotificationsPage() {
  return <NotificationsView />;
}
