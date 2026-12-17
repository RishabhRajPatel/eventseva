import { ItemEditor } from './ItemEditor';

export default async function InventoryItemPage({ params }: PageProps<'/partner/inventory/[id]'>) {
  const { id } = await params;
  return <ItemEditor itemId={id === 'new' ? null : id} />;
}
