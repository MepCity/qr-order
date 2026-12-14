'use client';
import { useState, type RefObject } from 'react';
import { ChevronRight, CircleCheck, MapPin } from 'lucide-react';
import type { I18n } from '../i18n';
import type { MenuData, Product } from '../types';
import type { Receipt } from './cart';
import type { GuestRoundDto } from './guestApi';
import { receiptLabels } from './receiptLabels';
import { isWithdrawableState } from './roundPolling';
import { CloseSheetButton, OptionLine } from './ShoppingParts';
import ops from './GuestOps.module.css';
import s from '@qr/guest-theme/Shopping.module.css';

export interface ReceiptPanelProps {
  receipt: Receipt;
  liveRound?: GuestRoundDto | undefined;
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
}

export default function ReceiptPanel({
  receipt,
  liveRound,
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
}: ReceiptPanelProps) {
  const { t, money: price } = i18n;
  const [confirming, setConfirming] = useState(false);
  const netMinor = liveRound
    ? Math.max(0, liveRound.totalMinor - liveRound.voidedMinor)
    : receipt.totalMinor;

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
        <CircleCheck className={s.check} size={42} strokeWidth={1.5} />
        <h2 id="shopping-title" tabIndex={-1} ref={headingRef}>
          {hasLines ? t('receipt.last') : t('receipt.recorded')}
        </h2>
        <section data-testid="receipt" className={s.receipt}>
          <div className={s.meta}>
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
            <p className={s.state} data-testid="receipt-live-status" data-status={liveRound.status}>
              {/* While it waits, say what it waits for (staff, payment, reception). */}
              {liveRound.status === 'PENDING' && receipt.state.startsWith('AWAITING_')
                ? t(`receipt.${receipt.state}`)
                : t(`orders.status.${liveRound.status}`)}
            </p>
          ) : (
            <p className={s.state} data-testid="receipt-initial-status">
              {t(`receipt.${receipt.state}`)}
            </p>
          )}
          {liveRound?.reason && (
            <p className={ops.reasonText} data-testid="receipt-live-reason">
              {t('orders.reason', { reason: liveRound.reason })}
            </p>
          )}
          {withdrawMessage && (
            <p className={ops.reasonText} role="alert" data-testid="withdraw-message">
              {withdrawMessage}
            </p>
          )}
          {receipt.items.map((line, i) => {
            const labels = receiptLabels(line, products.get(line.productId), data);
            const voided = liveRound?.lines[i]?.voided === true;
            return (
              <div key={i + ':' + line.productId} className={s.summary}>
                <div className={s.spread}>
                  <strong className={voided ? ops.voidedLine : undefined}>
                    {i18n.number(line.quantity)}&nbsp;×&nbsp;
                    <span lang={labels.name.lang}>{labels.name.text}</span>
                    {voided ? ` (${t('orders.voidedLine')})` : ''}
                  </strong>
                  <b className={voided ? ops.voidedLine : undefined}>
                    {price(line.quantity * line.unitMinor, receipt.currency)}
                  </b>
                </div>
                {labels.options.length > 0 && (
                  <ul className={s.chosen} aria-label={t('bag.options')}>
                    {labels.options.map((option) => (
                      <li key={option.key}>
                        <OptionLine
                          group={option.group}
                          choice={option.choice}
                          deltaMinor={option.deltaMinor}
                          currency={receipt.currency}
                          i18n={i18n}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                {line.note && <div className={s.lineNote}>{line.note}</div>}
              </div>
            );
          })}
          {receipt.note && <p className={s.lineNote}>{receipt.note}</p>}
          <div className={s.spread}>
            <strong>
              {liveRound && liveRound.voidedMinor > 0 ? t('orders.netTotal') : t('receipt.total')}
            </strong>
            <b data-testid="receipt-total">{price(netMinor, receipt.currency)}</b>
          </div>
          {liveRound && onWithdraw && isWithdrawableState(liveRound.state) && !confirming && (
            <div className={ops.actionRow}>
              <button
                type="button"
                className={ops.secondaryBtn}
                disabled={withdrawBusy}
                onClick={() => setConfirming(true)}
                data-testid="receipt-withdraw-btn"
              >
                {t('orders.withdraw')}
              </button>
            </div>
          )}
          {liveRound && onWithdraw && isWithdrawableState(liveRound.state) && confirming && (
            <div className={ops.confirmBox} role="alertdialog" data-testid="withdraw-confirm-box">
              <span>{t('orders.withdrawConfirm')}</span>
              <div className={ops.actionRow}>
                <button
                  type="button"
                  className={ops.dangerBtn}
                  disabled={withdrawBusy}
                  onClick={() => {
                    setConfirming(false);
                    void onWithdraw(liveRound.id);
                  }}
                  data-testid="withdraw-confirm-accept"
                >
                  {withdrawBusy ? t('orders.withdrawBusy') : t('orders.withdrawAccept')}
                </button>
                <button
                  type="button"
                  className={ops.secondaryBtn}
                  disabled={withdrawBusy}
                  onClick={() => setConfirming(false)}
                  data-testid="withdraw-confirm-cancel"
                >
                  {t('orders.withdrawKeep')}
                </button>
              </div>
            </div>
          )}
          {data.mode === 'DEMO' && <p className={s.disclaimer}>{t('receipt.demo')}</p>}
        </section>
      </div>
      <div className={s.footer}>
        {roundCount > 1 && onOpenOrders && (
          <button
            type="button"
            className={ops.secondaryBtn}
            onClick={onOpenOrders}
            data-testid="open-all-orders"
          >
            {t('orders.viewAll')}
          </button>
        )}
        <button
          className={s.primary}
          data-testid={hasLines ? 'back-to-cart' : 'back-to-menu'}
          onClick={hasLines ? onBackToCart : onClose}
        >
          {hasLines ? t('bag.backToBag') : t('bag.backToMenu')}
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  );
}
