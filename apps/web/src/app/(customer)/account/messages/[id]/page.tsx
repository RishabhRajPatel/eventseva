import type { Metadata } from 'next';
import { ThreadView } from './ThreadView';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function ThreadPage({ params }: PageProps<'/account/messages/[id]'>) {
  const { id } = await params;
  return <ThreadView conversationId={id} />;
}
