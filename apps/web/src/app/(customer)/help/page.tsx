import type { Metadata } from 'next';
import { HelpView } from './HelpView';

export const metadata: Metadata = {
  title: 'Help and support',
  description: 'How booking, paying, cancelling and refunds work on EventSeva, and how to reach us.',
};

export default function HelpPage() {
  return <HelpView />;
}
