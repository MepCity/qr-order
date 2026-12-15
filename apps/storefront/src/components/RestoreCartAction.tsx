'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import o from '@qr/guest-theme/Orders.module.css';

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
      <div className={o.confirmBox} role="alertdialog" data-testid="restore-cart-confirm">
        <span>{t('orders.restoreCartConfirm')}</span>
        <div className={o.actionRow}>
          <button
            type="button"
            className={o.dangerConfirmBtn}
            onClick={() => {
              setConfirming(false);
              onRestore();
            }}
            data-testid="restore-cart-replace"
          >
            {upperUi(t('orders.restoreCartReplace'), i18n.ui)}
          </button>
          <button
            type="button"
            className={o.secondaryBtn}
            onClick={() => setConfirming(false)}
            data-testid="restore-cart-keep"
          >
            {upperUi(t('orders.restoreCartKeep'), i18n.ui)}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={o.actionRow}>
      <button
        type="button"
        className={o.payDockBtn}
        onClick={() => (cartHasLines ? setConfirming(true) : onRestore())}
        data-testid={testId}
      >
        {upperUi(t('orders.restoreCart'), i18n.ui)}
      </button>
    </div>
  );
}
