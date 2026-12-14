import type { Metadata } from 'next';
import PayReturnView from '../../../components/PayReturnView';
import { createI18n } from '../../../i18n';
import { guessUi } from '../../../i18n/messages';
import { requestPreferences } from '../../../i18n/request';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ code: string }> };

export async function generateMetadata(): Promise<Metadata> {
  const preferences = await requestPreferences();
  const i18n = createI18n(guessUi(preferences), 'XXX');
  return {
    title: i18n.t('payReturn.documentTitle'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function PayReturnPage({ params }: Props) {
  const { code } = await params;
  const preferences = await requestPreferences();
  const ui = guessUi(preferences);
  return <PayReturnView returnCode={code} ui={ui} />;
}
