import { ServiceEditor } from './ServiceEditor';

export default async function ServicePage({ params }: PageProps<'/partner/services/[id]'>) {
  const { id } = await params;
  // `new` is not a service id; it is the empty form.
  return <ServiceEditor serviceId={id === 'new' ? null : id} />;
}
