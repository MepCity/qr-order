'use client';

import { useI18n } from '../../i18n/context';
import type { RoundDetailDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function VisitRoundCard({
  round,
  canSettle,
  canVoid,
  busy,
  onSettle,
  onCancel,
}: {
  readonly round: RoundDetailDto;
  readonly canSettle: boolean;
  readonly canVoid: boolean;
  readonly busy: boolean;
  readonly onSettle: (round: RoundDetailDto) => void;
  readonly onCancel: (round: RoundDetailDto) => void;
}) {
  const { i18n } = useI18n();
  const canManualSettle =
    canSettle &&
    !round.settlement &&
    round.paymentMethod !== 'ROOM_CHARGE' &&
    (round.state === 'ACCEPTED' || round.state === 'COMPLETED') &&
    round.dueMinor > 0;

  return (
    <article className={styles.ticketCard} data-testid={`visit-round-${round.id}`}>
      <div className={styles.ticketHeader}>
        <div>
          <strong>
            {round.number !== null
              ? i18n.t('ops.ticket.round', { number: round.number })
              : i18n.t('ops.ticket.roundNoNumber')}
          </strong>{' '}
          <span className={ui.badge}>{i18n.t(`ops.roundState.${round.state}`)}</span>{' '}
          <span className={ui.muted}>{i18n.t(`settings.payment.${round.paymentMethod}`)}</span>
        </div>
        <strong>{i18n.money(round.totalMinor, round.currency)}</strong>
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

      {round.settlement && (
        <div className={ui.inlineActions}>
          <span className={`${ui.badge} ${ui.badgeOk}`}>
            {i18n.t('ops.checks.settledBadge', {
              method: i18n.t(`ops.settlement.${round.settlement.method}`),
            })}
            : {i18n.money(round.settlement.amountMinor, round.currency)}
          </span>
          {round.settlement.afterClose && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagAfterClose')}
            </span>
          )}
          {round.settlement.voidedAfter && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagVoidedAfter')}
            </span>
          )}
          {round.settlement.sameActorVoided && (
            <span className={`${ui.badge} ${ui.badgeWarn}`}>
              {i18n.t('ops.checks.flagSameActor')}
            </span>
          )}
        </div>
      )}

      <div className={ui.inlineActions}>
        {canManualSettle && (
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onSettle(round)}
            data-testid={`detail-settle-round-${round.id}`}
          >
            {i18n.t('ops.inbox.settle')} ({i18n.money(round.dueMinor, round.currency)})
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
