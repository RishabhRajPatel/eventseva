import { HistoryView } from './HistoryView';

export default async function ServiceHistoryPage({ params }: PageProps<'/partner/services/[id]/history'>) {
  const { id } = await params;
  return <HistoryView serviceId={id} />;
}
