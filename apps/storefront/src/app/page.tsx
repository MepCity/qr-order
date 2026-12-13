import StaticNotice from '../components/StaticNotice';
import { guessUi, translate } from '../i18n/messages';
import { requestPreferences } from '../i18n/request';

export async function generateMetadata() {
  return { title: translate(guessUi(await requestPreferences()), 'page.landing.documentTitle') };
}

// Neutral entry point: no venue, no table and no ordering until a point's QR code is scanned.
export default async function Home() {
  return (
    <StaticNotice page="landing" testId="landing" primary={guessUi(await requestPreferences())} />
  );
}
