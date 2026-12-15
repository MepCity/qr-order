'use client';
import type { RefObject } from 'react';
import { ChevronRight, CircleCheck, MapPin } from 'lucide-react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { MenuData, Product } from '../types';
import type { Receipt } from './cart';
import type { GuestRoundDto } from './guestApi';
import type { GuestBillRoundDto } from './guestPayApi';
import { paymentEndReason } from './GuestRoundCard';
import { PrepaidPayBox } from './PrepaidPayBox';
import { ReceiptLines } from './ReceiptLines';
import { RestoreCartAction } from './RestoreCartAction';
import { RoundPayInfo } from './RoundPayInfo';
import { isWithdrawableState } from './roundPolling';
import { CloseSheetButton } from './ShoppingParts';
import type { GuestBillState } from './useGuestBill';
import { WithdrawControl } from './WithdrawControl';
import o from '@qr/guest-theme/Orders.module.css';
import cs from '@qr/guest-theme/CartSheet.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

export interface ReceiptPanelProps {
  receipt: Receipt;
  liveRound?: GuestRoundDto | undefined;
  billRound?: GuestBillRoundDto | undefined;
  billState?: GuestBillState | undefined;
  roundCount?: number;
  withdrawBusy?: boolean;
  withdrawMessage?: string | null;
  data: Pick<MenuData, 'point' | 'mode' | 'locale' | 'defaultLocale'>;
  products: ReadonlyMap<string, Product>;
  hasLines: boolean;
  busy: boolean;
  i18n: I18n;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onBackToCart: () => void;
  onOpenOrders?: () => void;
  onWithdraw?: (roundId: string) => Promise<void>;
  onRestoreCart?: () => void;
}

export default function ReceiptPanel({
  receipt,
  liveRound,
  billRound,
  billState,
  roundCount = 0,
  withdrawBusy = false,
  withdrawMessage = null,
  data,
  products,
  hasLines,
  busy,
  i18n,
  headingRef,
  onClose,
  onBackToCart,
  onOpenOrders,
  onWithdraw,
  onRestoreCart,
}: ReceiptPanelProps) {
  const { t, money: price } = i18n;
  const netMinor = liveRound
    ? Math.max(0, liveRound.totalMinor - liveRound.voidedMinor)
    : receipt.totalMinor;
  const awaitingPayment =
    receipt.state === 'AWAITING_PAYMENT' && (!liveRound || liveRound.state === 'AWAITING_PAYMENT');
  const endReasonCode = paymentEndReason(liveRound);

  return (
    <>
      <div className={s.top}>
        <span lang={i18n.locale}>
          <MapPin size={15} />
          {data.point}
        </span>
        <CloseSheetButton busy={busy} i18n={i18n} onClose={onClose} />
      </div>
      <div className={s.scroll} data-scroll="">
        <CircleCheck className={cs.check} size={42} strokeWidth={1.5} />
        <h2
          id="shopping-title"
          tabIndex={-1}
          ref={headingRef}
          aria-label={hasLines ? t('receipt.last') : t('receipt.recorded')}
        >
          {upperUi(hasLines ? t('receipt.last') : t('receipt.recorded'), i18n.ui)}
        </h2>
        <section data-testid="receipt">
          <div className={`${s.meta} ${cs.receiptMeta}`}>
            <span>#{receipt.id.slice(0, 8).toUpperCase()}</span>
            {liveRound?.number !== undefined && liveRound.number !== null && (
              <span data-testid="receipt-round-number">
                {' '}
                · {t('orders.roundNumber', { number: liveRound.number })}
              </span>
            )}{' '}
            {t(`payment.${receipt.method}`)}
          </div>
          {liveRound ? (
            <p
              className={cs.state}
              data-testid="receipt-live-status"
              data-status={liveRound.status}
            >
              {/* While it waits, say what it waits for (staff, payment, reception). */}
              {liveRound.status === 'PENDING' && receipt.state.startsWith('AWAITING_')
                ? t(`receipt.${receipt.state}`)
                : t(`orders.status.${liveRound.status}`)}
            </p>
          ) : (
            <p className={cs.state} data-testid="receipt-initial-status">
              {t(`receipt.${receipt.state}`)}
            </p>
          )}
          {liveRound?.reason && (
            <p className={o.reasonBox} data-testid="receipt-live-reason">
              {t('orders.reason', { reason: liveRound.reason })}
            </p>
          )}
          {endReasonCode && (
            <p className={o.reasonBox} data-testid="receipt-end-reason">
              {t(`orders.endReason.${endReasonCode}`)}
            </p>
          )}
          {withdrawMessage && (
            <p className={o.reasonBox} role="alert" data-testid="withdraw-message">
              {withdrawMessage}
            </p>
          )}
          <ReceiptLines
            receipt={receipt}
            liveRound={liveRound}
            data={data}
            products={products}
            i18n={i18n}
          />
          {receipt.note && <p className={s.lineNote}>{receipt.note}</p>}
          <div className={`${s.spread} ${cs.receiptTotal}`}>
            <strong>
              {upperUi(
                liveRound && liveRound.voidedMinor > 0 ? t('orders.netTotal') : t('receipt.total'),
                i18n.ui,
              )}
            </strong>
            <b data-testid="receipt-total">{price(netMinor, receipt.currency)}</b>
          </div>
          {billRound && (
            <RoundPayInfo
              billRound={billRound}
              currency={receipt.currency}
              testIdPrefix="receipt-pay"
              i18n={i18n}
            />
          )}
          {awaitingPayment && billState && (
            <PrepaidPayBox billRound={billRound} billState={billState} i18n={i18n} />
          )}
          {endReasonCode && onRestoreCart && (
            <RestoreCartAction
              cartHasLines={hasLines}
              i18n={i18n}
              testId="restore-cart-btn"
              onRestore={onRestoreCart}
            />
          )}
          {liveRound && onWithdraw && isWithdrawableState(liveRound.state) && (
            <WithdrawControl
              roundId={liveRound.id}
              busy={withdrawBusy}
              buttonTestId="receipt-withdraw-btn"
              i18n={i18n}
              onWithdraw={onWithdraw}
            />
          )}
          {data.mode === 'DEMO' && <p className={cs.disclaimer}>{t('receipt.demo')}</p>}
        </section>
      </div>
      <div className={`${s.footer} ${o.footerStack}`}>
        {roundCount > 1 && onOpenOrders && (
          <button
            type="button"
            className={`${o.secondaryBtn} ${o.fullWidth}`}
            onClick={onOpenOrders}
            data-testid="open-all-orders"
          >
            {upperUi(t('orders.viewAll'), i18n.ui)}
          </button>
        )}
        <button
          className={s.primary}
          data-testid={hasLines ? 'back-to-cart' : 'back-to-menu'}
          onClick={hasLines ? onBackToCart : onClose}
        >
          {upperUi(hasLines ? t('bag.backToBag') : t('bag.backToMenu'), i18n.ui)}
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  );
}
