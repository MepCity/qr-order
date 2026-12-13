import Storefront from '../../../components/Storefront';
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <Storefront key={token} token={token} />;
}
