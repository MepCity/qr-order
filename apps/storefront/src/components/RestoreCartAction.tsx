'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import ops from './GuestOps.module.css';

/**
 * "Put this order back in the bag" for an order whose payment failed. An empty bag is filled at
 * once; a bag that already holds something is replaced only after the guest confirms.
 */
export function RestoreCartAction({
  cartHasLines,
  i18n,
  testId,
  onRestore,
}: {
  readonly cartHasLines: boolean;
  readonly i18n: I18n;
  readonly testId: string;
  readonly onRestore: () => void;
}) {
  const { t } = i18n;
  const [confirming, setConfirming] = useState(false);

  if (confirming && cartHasLines) {
    return (
      <div className={ops.confirmBox} role="alertdialog" data-testid="restore-cart-confirm">
        <span>{t('orders.restoreCartConfirm')}</span>
        <div className={ops.actionRow}>
          <button
            type="button"
            className={ops.dangerBtn}
            onClick={() => {
              setConfirming(false);
              onRestore();
            }}
            data-testid="restore-cart-replace"
          >
            {t('orders.restoreCartReplace')}
          </button>
          <button
            type="button"
            className={ops.secondaryBtn}
            onClick={() => setConfirming(false)}
            data-testid="restore-cart-keep"
          >
            {t('orders.restoreCartKeep')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={ops.actionRow}>
      <button
        type="button"
        className={ops.payDockBtn}
        onClick={() => (cartHasLines ? setConfirming(true) : onRestore())}
        data-testid={testId}
      >
        {t('orders.restoreCart')}
      </button>
    </div>
  );
}
