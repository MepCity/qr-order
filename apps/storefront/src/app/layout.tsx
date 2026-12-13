import '@qr/guest-theme/base.css';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { guessUi } from '../i18n/messages';
import { requestPreferences } from '../i18n/request';

export const metadata = { title: 'QR', robots: { index: false, follow: false } };
export const viewport = { themeColor: '#fbfaf7', viewportFit: 'cover' };
export default async function Layout({ children }: { children: ReactNode }) {
  // Every page is rendered per request so Next can attach the CSP nonce from src/proxy.ts.
  await connection();
  // The guest's likely language until a menu says which one it is in (Storefront sets it then).
  const lang = guessUi(await requestPreferences());
  return (
    <html lang={lang}>
      <body>{children}</body>
    </html>
  );
}
