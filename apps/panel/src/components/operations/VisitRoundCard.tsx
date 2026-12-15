'use client';

import { useI18n } from '../../i18n/context';
import type { RoundDetailDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

/** The element id of a round's settle button (dialogs give focus back to it). */
export const settleButtonId = (roundId: string) => `settle-round-${roundId}`;

export function VisitRoundCard({
  round,
  canSettle,
  canVoid,
  canRefund,
  busy,
  onSettle,
  onCancel,
  onManualRefund,
}: {
  readonly round: RoundDetailDto;
  readonly canSettle: boolean;
  readonly canVoid: boolean;
  readonly canRefund: boolean;
  readonly busy: boolean;
  readonly onSettle: (round: RoundDetailDto) => void;
  readonly onCancel: (round: RoundDetailDto) => void;
  readonly onManualRefund: (round: RoundDetailDto) => void;
}) {
  const { i18n } = useI18n();
  const { payableMinor, heldMinor, settlements } = round;
  const hasManualSettlement = settlements.some((s) => s.source === 'MANUAL');
  const canManualSettle =
    canSettle &&
    !hasManualSettlement &&
    round.paymentMethod !== 'ROOM_CHARGE' &&
    (round.state === 'ACCEPTED' || round.state === 'COMPLETED') &&
    payableMinor > 0;
  const refundDebtMinor = round.refundDebtMinor;
  const stateClass =
    round.state === 'CANCELLED' || round.state === 'REJECTED' || refundDebtMinor > 0
      ? styles.ticketStateProblem
      : round.state === 'AWAITING_STAFF' ||
          round.state === 'AWAITING_ROOM_APPROVAL' ||
          round.state === 'AWAITING_PAYMENT' ||
          heldMinor > 0
        ? styles.ticketStateAttention
        : round.state === 'COMPLETED' || (round.state === 'ACCEPTED' && payableMinor === 0)
          ? styles.ticketStateReady
          : '';

  return (
    <article
      className={`${styles.ticketCard} ${stateClass}`}
      data-testid={`visit-round-${round.id}`}
    >
      <div className={styles.ticketHeader}>
        <div>
          <strong>
            {round.number !== null
              ? i18n.t('ops.ticket.round', { number: round.number })
              : i18n.t('ops.ticket.roundNoNumber')}
          </strong>{' '}
          <span className={ui.badge}>{i18n.t(`ops.roundState.${round.state}`)}</span>{' '}
          <span className={ui.muted}>{i18n.t(`settings.payment.${round.paymentMethod}`)}</span>
          {heldMinor > 0 && (
            <>
              {' '}
              <span
                className={`${ui.badgeData} ${ui.badgeWarn}`}
                data-testid={`round-payment-in-progress-${round.id}`}
              >
                {i18n.t('ops.checks.paymentInProgress')} ({i18n.money(heldMinor, round.currency)})
              </span>
            </>
          )}
        </div>
        <strong className={styles.amountDisplay}>
          {i18n.money(round.totalMinor, round.currency)}
        </strong>
      </div>

      <ul className={styles.itemList}>
        {round.lines.map((line) => (
          <li key={line.position} className={styles.itemTop}>
            <span className={line.void ? styles.voidedText : undefined}>
              {i18n.number(line.quantity)} × {line.name}
              {line.void && ` (${i18n.t('ops.ticket.voided')}: ${line.void.reason})`}
            </span>
            <span>{i18n.money(line.totalMinor, round.currency)}</span>
          </li>
        ))}
      </ul>

      {settlements.length > 0 && (
        <div className={ui.inlineActions} data-testid={`round-settlements-${round.id}`}>
          {settlements.map((st, idx) => (
            <span
              key={st.id ?? `${st.source}-${idx}`}
              className={`${ui.badgeData} ${ui.badgeOk}`}
              data-settlement-source={st.source}
            >
              {st.source === 'PROVIDER'
                ? i18n.t('ops.checks.onlinePaymentShare')
                : i18n.t('ops.checks.settledBadge', {
                    method: i18n.t(`ops.settlement.${st.method}`),
                  })}
              : {i18n.money(st.amountMinor, round.currency)}
            </span>
          ))}
          {round.settlement?.afterClose && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagAfterClose')}
            </span>
          )}
          {round.settlement?.voidedAfter && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagVoidedAfter')}
            </span>
          )}
          {round.settlement?.sameActorVoided && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagSameActor')}
            </span>
          )}
        </div>
      )}

      {refundDebtMinor > 0 && (
        <div className={ui.inlineActions}>
          <span
            className={`${ui.badgeData} ${ui.badgeWarn}`}
            data-testid={`round-refund-debt-${round.id}`}
          >
            {i18n.t('ops.checks.refundDebt')}: {i18n.money(refundDebtMinor, round.currency)}
          </span>
        </div>
      )}

      <div className={ui.inlineActions}>
        {canManualSettle && (
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onSettle(round)}
            id={settleButtonId(round.id)}
            data-testid={`detail-settle-round-${round.id}`}
          >
            {i18n.t('ops.inbox.settle')}{' '}
            <span className={ui.dataText}>({i18n.money(payableMinor, round.currency)})</span>
          </button>
        )}
        {canRefund && refundDebtMinor > 0 && (
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onManualRefund(round)}
            data-testid={`detail-manual-refund-${round.id}`}
          >
            {i18n.t('ops.checks.manualRefundBtn')}{' '}
            <span className={ui.dataText}>({i18n.money(refundDebtMinor, round.currency)})</span>
          </button>
        )}
        {canVoid && round.state === 'ACCEPTED' && (
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onCancel(round)}
            data-testid={`detail-cancel-round-${round.id}`}
          >
            {i18n.t('ops.checks.cancelRound')}
          </button>
        )}
      </div>
    </article>
  );
}
