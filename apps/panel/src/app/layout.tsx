import './globals.css';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { I18nProvider } from '../i18n/context';
import { guessUi, translate } from '../i18n/messages';
import { requestPanelPreferences } from '../i18n/request';

export async function generateMetadata(): Promise<Metadata> {
  const ui = guessUi(await requestPanelPreferences());
  return {
    title: translate(ui, 'app.title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Dynamic per-request rendering so Next attaches the CSP nonce and never caches authenticated HTML.
  await connection();
  const ui = guessUi(await requestPanelPreferences());
  return (
    <html lang={ui}>
      <body>
        <I18nProvider initialLocale={ui}>{children}</I18nProvider>
      </body>
    </html>
  );
}
