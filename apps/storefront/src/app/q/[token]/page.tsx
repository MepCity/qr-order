import Storefront from '../../../components/Storefront';
import { guessUi, translate } from '../../../i18n/messages';
import { requestPreferences } from '../../../i18n/request';

export async function generateMetadata() {
  return { title: translate(guessUi(await requestPreferences()), 'menu.title') + ' · QR' };
}

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const [{ token }, preferences] = await Promise.all([params, requestPreferences()]);
  return <Storefront key={token} token={token} preferences={preferences} />;
}
