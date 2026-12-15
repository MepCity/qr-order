'use client';

import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import type { GuestRoundDto } from './guestApi';
import type { GuestBillRoundDto } from './guestPayApi';
import { RestoreCartAction } from './RestoreCartAction';
import { RoundPayInfo } from './RoundPayInfo';
import { isWithdrawableState } from './roundPolling';
import { WithdrawControl } from './WithdrawControl';
import o from '@qr/guest-theme/Orders.module.css';

const PAYMENT_END_REASONS = new Set(['PAYMENT_FAILED', 'PAYMENT_TIMEOUT', 'PAYMENT_CANCELLED']);

/** The payment reason a round ended with, if it ended because its prepayment did not happen. */
export function paymentEndReason(round: Pick<GuestRoundDto, 'reasonCode'> | undefined) {
  const code = round?.reasonCode;
  return code && PAYMENT_END_REASONS.has(code) ? code : null;
}

function badgeTone(status: GuestRoundDto['status']): string {
  if (status === 'READY' || status === 'SERVED') return o.statusPositive ?? '';
  if (status === 'REJECTED' || status === 'CANCELLED' || status === 'WITHDRAWN') {
    return o.statusNegative ?? '';
  }
  return '';
}

export function GuestRoundCard({
  round,
  billRound,
  canRestoreCart,
  cartHasLines,
  i18n,
  withdrawBusy,
  onWithdraw,
  onRestoreCart,
}: {
  readonly round: GuestRoundDto;
  readonly billRound?: GuestBillRoundDto | undefined;
  readonly canRestoreCart?: boolean | undefined;
  readonly cartHasLines?: boolean | undefined;
  readonly i18n: I18n;
  readonly withdrawBusy: boolean;
  readonly onWithdraw: (roundId: string) => Promise<void>;
  readonly onRestoreCart?: (() => void) | undefined;
}) {
  const { t, money } = i18n;
  const netMinor = Math.max(0, round.totalMinor - round.voidedMinor);
  const endReasonCode = paymentEndReason(round);
  const roundLabel =
    round.number !== null
      ? t('orders.roundNumber', { number: round.number })
      : t('orders.roundFallback');

  return (
    <article
      className={o.roundBlock}
      data-testid={`guest-round-${round.id}`}
      data-round-status={round.status}
    >
      <div className={o.roundHead}>
        <h3 className={o.roundTitle}>{upperUi(roundLabel, i18n.ui)}</h3>
        <span
          className={`${o.statusTag} ${badgeTone(round.status)}`}
          data-testid={`guest-round-status-${round.id}`}
        >
          {upperUi(t(`orders.status.${round.status}`), i18n.ui)}
        </span>
      </div>

      {round.reason && (
        <p className={o.reasonBox} data-testid={`guest-round-reason-${round.id}`}>
          {t('orders.reason', { reason: round.reason })}
        </p>
      )}
      {endReasonCode && (
        <p className={o.reasonBox} data-testid={`guest-round-end-reason-${round.id}`}>
          {t(`orders.endReason.${endReasonCode}`)}
        </p>
      )}

      <ul className={o.lineList}>
        {round.lines.map((line) => (
          <li key={line.position} className={o.lineRow}>
            <span className={`${o.lineName} ${line.voided ? (o.voidedLine ?? '') : ''}`}>
              {i18n.number(line.quantity)} × {line.name}
              {line.voided ? ` (${t('orders.voidedLine')})` : ''}
            </span>
            <span className={`${o.lineAmount} ${line.voided ? (o.voidedLine ?? '') : ''}`}>
              {money(line.quantity * line.unitMinor, round.currency)}
            </span>
          </li>
        ))}
      </ul>

      <div className={o.totalRow}>
        <span>
          {upperUi(round.voidedMinor > 0 ? t('orders.netTotal') : t('receipt.total'), i18n.ui)}
        </span>
        <strong data-testid={`guest-round-total-${round.id}`}>
          {money(netMinor, round.currency)}
        </strong>
      </div>
      {billRound && (
        <RoundPayInfo
          billRound={billRound}
          currency={round.currency}
          testIdPrefix={`round-pay-${round.id}`}
          i18n={i18n}
        />
      )}
      {endReasonCode && canRestoreCart && onRestoreCart && (
        <RestoreCartAction
          cartHasLines={cartHasLines === true}
          i18n={i18n}
          testId={`restore-cart-${round.id}`}
          onRestore={onRestoreCart}
        />
      )}
      {isWithdrawableState(round.state) && (
        <WithdrawControl
          roundId={round.id}
          busy={withdrawBusy}
          buttonTestId={`withdraw-round-${round.id}`}
          i18n={i18n}
          onWithdraw={onWithdraw}
        />
      )}
    </article>
  );
}
