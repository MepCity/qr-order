import { storefrontOrigin } from '../../../../../api-upstream';
import { PointDetailView } from '../../../../../components/structure/PointDetailView';

export default async function PointDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PointDetailView pointId={id} guestOrigin={storefrontOrigin()} />;
}
