import PointNotice from '../../components/PointNotice';
import { guessUi } from '../../i18n/messages';
import { requestPreferences } from '../../i18n/request';
import { UNKNOWN_POINT_TITLE } from './[token]/titles';

// An unknown or withdrawn QR code (app/q/[token]/layout.tsx): no branch, so no branch language.
export const metadata = { title: UNKNOWN_POINT_TITLE, robots: { index: false, follow: false } };

export default async function PointNotFound() {
  return <PointNotice problem="invalid" ui={guessUi(await requestPreferences())} />;
}
