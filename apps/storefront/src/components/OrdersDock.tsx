'use client';

import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { GuestRoundDto } from './guestApi';
import dock from '@qr/guest-theme/OrdersDock.module.css';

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
  const ordersLabel = latestRound
    ? i18n.t('orders.pill', {
        count: rounds.length,
        status: i18n.t(`orders.status.${latestRound.status}`),
      })
    : '';
  return (
    <div
      className={`${dock.ordersDock ?? ''} ${raised ? (dock.ordersDockRaised ?? '') : ''}`}
      data-testid="orders-dock"
      lang={i18n.ui}
    >
      {latestRound && (
        <button
          type="button"
          className={dock.ordersBtn}
          onClick={onOpenOrders}
          data-testid="orders-pill"
          data-latest-status={latestRound.status}
        >
          {upperUi(ordersLabel, i18n.ui)}
        </button>
      )}
      {canPayBill && (
        <button
          type="button"
          className={dock.payBtn}
          onClick={onOpenBill}
          data-testid="pay-bill-btn"
        >
          {upperUi(i18n.t('bill.openButton'), i18n.ui)}
        </button>
      )}
    </div>
  );
}
