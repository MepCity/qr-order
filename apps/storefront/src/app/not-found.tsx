import { QrCode } from 'lucide-react';

export const metadata = { title: 'Sayfa bulunamadı · QR' };

export default function NotFound() {
  return (
    <main className="pointState" data-testid="not-found">
      <QrCode size={40} aria-hidden="true" />
      <h1>Sayfa bulunamadı</h1>
      <p>Menüye ulaşmak için masanızdaki veya odanızdaki QR kodu yeniden okutun.</p>
      <p lang="en">Page not found. Scan the QR code at your table or in your room again.</p>
    </main>
  );
}
