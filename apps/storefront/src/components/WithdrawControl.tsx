'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import ops from './GuestOps.module.css';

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
      <div className={ops.actionRow}>
        <button
          type="button"
          className={ops.secondaryBtn}
          disabled={busy}
          onClick={() => setConfirming(true)}
          data-testid={buttonTestId}
        >
          {t('orders.withdraw')}
        </button>
      </div>
    );
  }
  return (
    <div className={ops.confirmBox} role="alertdialog" data-testid="withdraw-confirm-box">
      <span>{t('orders.withdrawConfirm')}</span>
      <div className={ops.actionRow}>
        <button
          type="button"
          className={ops.dangerBtn}
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            void onWithdraw(roundId);
          }}
          data-testid="withdraw-confirm-accept"
        >
          {busy ? t('orders.withdrawBusy') : t('orders.withdrawAccept')}
        </button>
        <button
          type="button"
          className={ops.secondaryBtn}
          disabled={busy}
          onClick={() => setConfirming(false)}
          data-testid="withdraw-confirm-cancel"
        >
          {t('orders.withdrawKeep')}
        </button>
      </div>
    </div>
  );
}
