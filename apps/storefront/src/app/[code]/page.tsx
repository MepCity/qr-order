import Storefront from '../../components/Storefront';
export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <Storefront key={code} code={code} />;
}
