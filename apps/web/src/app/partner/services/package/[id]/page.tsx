import { PackageEditor } from './PackageEditor';

export default async function PackagePage({ params }: PageProps<'/partner/services/package/[id]'>) {
  const { id } = await params;
  return <PackageEditor packageId={id === 'new' ? null : id} />;
}
