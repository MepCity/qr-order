'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import o from '@qr/guest-theme/Orders.module.css';

/** "Withdraw this order" with its confirmation, for a round the guest may still withdraw. */
export function WithdrawControl({
  roundId,
  busy,
  buttonTestId,
  i18n,
  onWithdraw,
}: {
  readonly roundId: string;
  readonly busy: boolean;
  readonly buttonTestId: string;
  readonly i18n: I18n;
  readonly onWithdraw: (roundId: string) => Promise<void>;
}) {
  const { t } = i18n;
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <div className={o.actionRow}>
        <button
          type="button"
          className={o.destructiveBtn}
          disabled={busy}
          onClick={() => setConfirming(true)}
          data-testid={buttonTestId}
        >
          {upperUi(t('orders.withdraw'), i18n.ui)}
        </button>
      </div>
    );
  }
  return (
    <div className={o.confirmBox} role="alertdialog" data-testid="withdraw-confirm-box">
      <span>{t('orders.withdrawConfirm')}</span>
      <div className={o.actionRow}>
        <button
          type="button"
          className={o.dangerConfirmBtn}
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            void onWithdraw(roundId);
          }}
          data-testid="withdraw-confirm-accept"
        >
          {upperUi(busy ? t('orders.withdrawBusy') : t('orders.withdrawAccept'), i18n.ui)}
        </button>
        <button
          type="button"
          className={o.secondaryBtn}
          disabled={busy}
          onClick={() => setConfirming(false)}
          data-testid="withdraw-confirm-cancel"
        >
          {upperUi(t('orders.withdrawKeep'), i18n.ui)}
        </button>
      </div>
    </div>
  );
}
