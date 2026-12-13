import StaticNotice, { everyLanguage } from '../components/StaticNotice';
import { FALLBACK_UI, guessUi, translate } from '../i18n/messages';
import { requestPreferences } from '../i18n/request';

// not-found takes no generateMetadata, so the title names the page in every catalog.
export const metadata = {
  title: everyLanguage(FALLBACK_UI, (locale) => translate(locale, 'page.notFound.title')) + ' · QR',
};

export default async function NotFound() {
  return (
    <StaticNotice
      page="notFound"
      testId="not-found"
      primary={guessUi(await requestPreferences())}
    />
  );
}
