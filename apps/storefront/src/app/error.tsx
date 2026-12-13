'use client';
import { QrCode } from 'lucide-react';

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="pointState" data-testid="page-error">
      <QrCode size={40} aria-hidden="true" />
      <h1>Bir sorun oluştu</h1>
      <p>Sayfa yüklenemedi. Tekrar deneyin veya QR kodu yeniden okutun.</p>
      <p lang="en">Something went wrong. Try again or scan the QR code again.</p>
      <button type="button" onClick={reset}>
        Tekrar dene · Try again
      </button>
    </main>
  );
}
