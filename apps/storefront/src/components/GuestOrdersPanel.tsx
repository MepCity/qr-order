'use client';

import { ChevronRight, MapPin } from 'lucide-react';
import type { RefObject } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { MenuData } from '../types';
import type { GuestRoundDto } from './guestApi';
import type { GuestBillDto } from './guestPayApi';
import { GuestRoundCard } from './GuestRoundCard';
import { CloseSheetButton } from './ShoppingParts';
import o from '@qr/guest-theme/Orders.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

export default function GuestOrdersPanel({
  rounds,
  bill,
  restorableReceiptId,
  cartHasLines,
  data,
  busy,
  withdrawBusyId,
  withdrawMessage,
  i18n,
  headingRef,
  onClose,
  onWithdraw,
  onOpenBill,
  onRestoreCart,
}: {
  readonly rounds: readonly GuestRoundDto[];
  readonly bill?: GuestBillDto | null | undefined;
  readonly restorableReceiptId?: string | undefined;
  readonly cartHasLines?: boolean | undefined;
  readonly data: Pick<MenuData, 'point'>;
  readonly busy: boolean;
  readonly withdrawBusyId: string | null;
  readonly withdrawMessage: string | null;
  readonly i18n: I18n;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly onClose: () => void;
  readonly onWithdraw: (roundId: string) => Promise<void>;
  readonly onOpenBill?: (() => void) | undefined;
  readonly onRestoreCart?: (() => void) | undefined;
}) {
  const { t } = i18n;
  const ordered = [...rounds].reverse();
  const billRoundById = new Map((bill?.own ?? []).map((r) => [r.roundId, r]));
  const canPayBill = !!bill && bill.online && bill.tablePayableMinor > 0;
  const canViewBill = !!bill && !canPayBill && (bill.payments.length > 0 || bill.own.length > 0);

  return (
    <>
      <div className={s.top}>
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef} aria-label={t('orders.title')}>
          {upperUi(t('orders.title'), i18n.ui)}
        </h2>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="" data-testid="guest-orders-panel">
        {withdrawMessage && (
          <p className={o.reasonBox} role="alert" data-testid="withdraw-message">
            {withdrawMessage}
          </p>
        )}
        {ordered.length === 0 ? (
          <div className={o.empty}>
            <p className={o.emptyTitle}>{upperUi(t('orders.empty'), i18n.ui)}</p>
          </div>
        ) : (
          ordered.map((round) => (
            <GuestRoundCard
              key={round.id}
              round={round}
              billRound={billRoundById.get(round.id)}
              canRestoreCart={restorableReceiptId === round.id}
              cartHasLines={cartHasLines}
              i18n={i18n}
              withdrawBusy={withdrawBusyId === round.id}
              onWithdraw={onWithdraw}
              onRestoreCart={onRestoreCart}
            />
          ))
        )}
      </div>
      <div className={`${s.footer} ${o.footerStack}`}>
        {onOpenBill && canPayBill && (
          <button
            type="button"
            className={`${o.payDockBtn} ${o.fullWidth}`}
            onClick={onOpenBill}
            data-testid="orders-pay-bill-btn"
          >
            {upperUi(t('bill.openButton'), i18n.ui)}
          </button>
        )}
        {onOpenBill && canViewBill && (
          <button
            type="button"
            className={`${o.secondaryBtn} ${o.fullWidth}`}
            onClick={onOpenBill}
            data-testid="orders-view-bill-btn"
          >
            {upperUi(t('bill.viewButton'), i18n.ui)}
          </button>
        )}
        <button
          type="button"
          className={onOpenBill && canPayBill ? `${o.secondaryBtn} ${o.fullWidth}` : s.primary}
          data-testid="back-to-menu"
          onClick={onClose}
        >
          {upperUi(t('bag.backToMenu'), i18n.ui)}
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  );
}
