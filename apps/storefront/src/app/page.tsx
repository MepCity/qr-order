import { QrCode } from 'lucide-react';

export const metadata = { title: 'QR menü' };

// Neutral entry point: no venue, no table and no ordering until a point's QR code is scanned.
export default function Home() {
  return (
    <main className="pointState" data-testid="landing">
      <QrCode size={40} aria-hidden="true" />
      <h1>Menü için QR kodunu okutun</h1>
      <p>Masanızdaki veya odanızdaki QR kodu telefonunuzun kamerasıyla okutun.</p>
      <p lang="en">Scan the QR code at your table or in your room to open the menu.</p>
    </main>
  );
}
