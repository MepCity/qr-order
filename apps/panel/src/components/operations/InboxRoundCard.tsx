'use client';

import { useI18n } from '../../i18n/context';
import type { InboxRoundDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import { TicketAge } from './TicketAge';

export function InboxRoundCard({
  round,
  canManage,
  canSettle,
  busy,
  onAccept,
  onReject,
  onApproveRoom,
  onSettle,
}: {
  readonly round: InboxRoundDto;
  readonly canManage: boolean;
  readonly canSettle: boolean;
  readonly busy: boolean;
  readonly onAccept: (round: InboxRoundDto) => void;
  readonly onReject: (round: InboxRoundDto) => void;
  readonly onApproveRoom: (round: InboxRoundDto) => void;
  readonly onSettle: (round: InboxRoundDto) => void;
}) {
  const { i18n } = useI18n();

  return (
    <article
      className={`${styles.ticketCard} ${styles.ticketStateAttention} ${busy ? styles.ticketCardPending : ''}`}
      aria-busy={busy || undefined}
      data-testid={`inbox-round-${round.id}`}
      data-round-state={round.state}
    >
      <div className={styles.ticketHeader}>
        <div>
          <strong>{round.pointLabel}</strong>{' '}
          <span className={ui.badge}>
            {round.number !== null
              ? i18n.t('ops.ticket.round', { number: round.number })
              : i18n.t('ops.ticket.roundNoNumber')}
          </span>{' '}
          <span className={`${ui.badge} ${ui.badgeWarn}`}>
            {i18n.t(`ops.roundState.${round.state}`)}
          </span>
        </div>
        <TicketAge since={round.createdAt} />
      </div>
      <div className={ui.muted}>
        {i18n.t(`settings.payment.${round.paymentMethod}`)} ·{' '}
        <strong className={styles.amountDisplay}>
          {i18n.money(round.totalMinor, round.currency)}
        </strong>
      </div>
      {round.note && (
        <div className={styles.noteBox}>
          <strong>{i18n.t('ops.ticket.note')}:</strong> {round.note}
        </div>
      )}
      <ul className={styles.itemList}>
        {round.lines.map((line) => (
          <li key={line.position} className={styles.itemRow}>
            <div>
              <strong>{i18n.number(line.quantity)} ×</strong> {line.name} ·{' '}
              {i18n.money(line.totalMinor, round.currency)}
            </div>
            {line.selections.length > 0 && (
              <ul className={styles.selectionList}>
                {line.selections.map((s) => (
                  <li key={s.position}>
                    {s.groupName}: {s.choiceName}
                  </li>
                ))}
              </ul>
            )}
            {line.note && <div className={styles.noteBox}>{line.note}</div>}
          </li>
        ))}
      </ul>
      <div className={ui.inlineActions}>
        {round.state === 'AWAITING_STAFF' && canManage && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onAccept(round)}
            data-testid={`accept-round-${round.id}`}
          >
            {busy ? i18n.t('ops.ticket.working') : i18n.t('ops.inbox.accept')}
          </button>
        )}
        {round.state === 'AWAITING_ROOM_APPROVAL' && canSettle && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onApproveRoom(round)}
            data-testid={`approve-room-${round.id}`}
          >
            {i18n.t('ops.inbox.approveRoom')}
          </button>
        )}
        {round.state === 'AWAITING_PAYMENT' && canSettle && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onSettle(round)}
            data-testid={`settle-round-${round.id}`}
          >
            {i18n.t('ops.inbox.settle')}
          </button>
        )}
        {canManage && (
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => onReject(round)}
            data-testid={`reject-round-${round.id}`}
          >
            {i18n.t('ops.inbox.reject')}
          </button>
        )}
      </div>
    </article>
  );
}
