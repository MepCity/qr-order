import '@qr/guest-theme/base.css';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { guessUi } from '../i18n/messages';
import { requestPreferences } from '../i18n/request';
import { POINT_HEADER } from '../point-header';
import { settledMenu } from '../server/request-menu';

export const metadata = { title: 'QR', robots: { index: false, follow: false } };
export const viewport = { themeColor: '#fbfaf7', viewportFit: 'cover' };

/**
 * The document language: on a guest page the language its menu is served in (fetched once per
 * request, src/server/request-menu.ts), elsewhere, or when the menu is late or missing, the
 * guest's likely language (Storefront then follows the menu in the browser).
 */
async function documentLanguage(): Promise<string> {
  const point = (await headers()).get(POINT_HEADER);
  const menu = point ? await settledMenu(point) : undefined;
  return menu?.kind === 'menu' ? menu.data.locale : guessUi(await requestPreferences());
}

export default async function Layout({ children }: { children: ReactNode }) {
  // Every page is rendered per request so Next can attach the CSP nonce from src/proxy.ts. It
  // also keeps every page out of the full route cache: a menu is never served to another request.
  await connection();
  const lang = await documentLanguage();
  return (
    <html lang={lang}>
      <body>{children}</body>
    </html>
  );
}
