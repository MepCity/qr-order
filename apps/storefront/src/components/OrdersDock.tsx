'use client';

import type { I18n } from '../i18n';
import type { GuestRoundDto } from './guestApi';
import ops from './GuestOps.module.css';

/** The floating buttons over the menu: the guest's orders and, when something is owed, the bill. */
export function OrdersDock({
  rounds,
  canPayBill,
  raised,
  i18n,
  onOpenOrders,
  onOpenBill,
}: {
  readonly rounds: readonly GuestRoundDto[];
  readonly canPayBill: boolean;
  readonly raised: boolean;
  readonly i18n: I18n;
  readonly onOpenOrders: () => void;
  readonly onOpenBill: () => void;
}) {
  const latestRound = rounds[rounds.length - 1];
  if (!latestRound && !canPayBill) return null;
  return (
    <div
      className={`${ops.ordersDock ?? ''} ${raised ? (ops.ordersDockRaised ?? '') : ''}`}
      lang={i18n.ui}
    >
      {latestRound && (
        <button
          type="button"
          className={ops.ordersPill}
          onClick={onOpenOrders}
          data-testid="orders-pill"
          data-latest-status={latestRound.status}
        >
          {i18n.t('orders.pill', {
            count: rounds.length,
            status: i18n.t(`orders.status.${latestRound.status}`),
          })}
        </button>
      )}
      {canPayBill && (
        <button
          type="button"
          className={ops.payDockBtn}
          onClick={onOpenBill}
          data-testid="pay-bill-btn"
        >
          {i18n.t('bill.openButton')}
        </button>
      )}
    </div>
  );
}
