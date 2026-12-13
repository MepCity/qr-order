import '@fontsource-variable/manrope';
import '@fontsource-variable/fraunces';
import '@fontsource-variable/fraunces/wght-italic.css';
import './global.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'Menü · QR', robots: { index: false, follow: false } };
export const viewport = { themeColor: '#fbfaf7', viewportFit: 'cover' };
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr">
      <body>{children}</body>
    </html>
  );
}
