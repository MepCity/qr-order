import type { Metadata } from 'next';
import Storefront from '../../../components/Storefront';
import { createI18n, menuTitle } from '../../../i18n';
import { guessUi } from '../../../i18n/messages';
import { requestPreferences } from '../../../i18n/request';
import { guestRuntime } from '../../../poll-config.mjs';
import { requestMenu } from '../../../server/request-menu';
import { UNKNOWN_POINT_TITLE } from './titles';

type Props = { params: Promise<{ token: string }> };

/** Named after the venue, never the token; a point's page is never indexed or previewed. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const [menu, preferences] = await Promise.all([requestMenu(token), requestPreferences()]);
  const i18n =
    menu.kind === 'menu'
      ? createI18n(menu.data.locale, menu.data.currency)
      : createI18n(guessUi(preferences), 'XXX');
  return {
    title:
      menu.kind === 'invalid'
        ? UNKNOWN_POINT_TITLE
        : menuTitle(i18n, menu.kind === 'menu' ? menu.data.venue : undefined),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/** A menu later than the first-byte budget (layout.tsx), streamed after loading.tsx. */
export default async function Page({ params }: Props) {
  const { token } = await params;
  const [menu, preferences] = await Promise.all([requestMenu(token), requestPreferences()]);
  return (
    <Storefront
      key={token}
      token={token}
      preferences={preferences}
      initial={menu}
      runtime={guestRuntime(process.env)}
    />
  );
}
