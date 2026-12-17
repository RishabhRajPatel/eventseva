import type { Metadata } from 'next';
import { MessagesView } from './MessagesView';

export const metadata: Metadata = {
  // Someone's conversations are theirs; there is nothing here to index.
  robots: { index: false, follow: false },
};

export default function MessagesPage() {
  return <MessagesView />;
}
