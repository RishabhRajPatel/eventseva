import { ThreadView } from './ThreadView';

export default async function PartnerThreadPage({ params }: PageProps<'/partner/messages/[id]'>) {
  const { id } = await params;
  return <ThreadView conversationId={id} />;
}
