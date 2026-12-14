import { notFound } from 'next/navigation';
import { storefrontOrigin } from '../../../../../api-upstream';
import { PointDetailView } from '../../../../../components/structure/PointDetailView';
import { isUuid } from '../../../../../lib/route-params';

export default async function PointDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The id goes into an upstream path (/points/:id); anything but a UUID is a 404 here.
  if (!isUuid(id)) notFound();
  return <PointDetailView pointId={id.toLowerCase()} guestOrigin={storefrontOrigin()} />;
}
