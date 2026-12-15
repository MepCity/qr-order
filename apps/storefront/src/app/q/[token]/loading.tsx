import { guessUi, translate } from '../../../i18n/messages';
import { requestPreferences } from '../../../i18n/request';

/** Sent first only when the menu takes longer than the first-byte budget (request-menu.ts). */
export default async function Loading() {
  const ui = guessUi(await requestPreferences());
  return (
    <main className="pointState" role="status" lang={ui} data-testid="menu-loading">
      <p>{translate(ui, 'menu.loading')}</p>
      <span className="pointStateProgress" aria-hidden="true" />
    </main>
  );
}
