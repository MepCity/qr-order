'use client';

import { useMemo } from 'react';
import { useI18n } from '../../i18n/context';
import { MAX_QR_BYTES, QrCapacityError, encodeQrMatrix, qrToSvgPath } from '../../qr';
import styles from './QrSheet.module.css';

export function QrSheet({ label, url }: { label: string; url: string }) {
  const { i18n } = useI18n();
  // Only an over-long link is an expected failure; anything else is a bug and must surface.
  const svg = useMemo(() => {
    try {
      return qrToSvgPath(encodeQrMatrix(url), 4);
    } catch (error) {
      if (error instanceof QrCapacityError) return null;
      throw error;
    }
  }, [url]);

  return (
    <div className={styles.sheet} data-testid="qr-sheet">
      <p className={styles.label}>{label}</p>
      <p className={styles.hint}>{i18n.t('qr.sheetScanHint')}</p>
      {!svg && (
        <p className={styles.hint} role="alert" data-testid="qr-encode-error">
          {i18n.t('qr.encodeFailed', { max: MAX_QR_BYTES })}
        </p>
      )}
      {svg && (
        <svg
          className={styles.svg}
          viewBox={'0 0 ' + svg.size + ' ' + svg.size}
          role="img"
          aria-label={i18n.t('qr.svgAlt', { label })}
          data-testid="qr-svg"
        >
          <rect width={svg.size} height={svg.size} fill="#ffffff" />
          <path d={svg.path} fill="#000000" />
        </svg>
      )}
      <p className={styles.url} data-testid="qr-sheet-url">
        {url}
      </p>
    </div>
  );
}
