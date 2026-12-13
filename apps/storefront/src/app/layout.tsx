import '@qr/guest-theme/base.css';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

export const metadata = { title: 'Menü · QR', robots: { index: false, follow: false } };
export const viewport = { themeColor: '#fbfaf7', viewportFit: 'cover' };
export default async function Layout({ children }: { children: ReactNode }) {
  // Every page is rendered per request so Next can attach the CSP nonce from src/proxy.ts.
  await connection();
  return (
    <html lang="tr">
      <body>{children}</body>
    </html>
  );
}
