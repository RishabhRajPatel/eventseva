import { SlotServiceEditor } from './SlotServiceEditor';

export default async function SlotServicePage({ params }: PageProps<'/partner/services/slot/[id]'>) {
  const { id } = await params;
  return <SlotServiceEditor serviceId={id === 'new' ? null : id} />;
}
