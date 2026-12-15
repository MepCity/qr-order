'use client';

import { useI18n } from '../../i18n/context';
import { canRevertTicket, canVoidTicket } from '../../lib/ops-helpers';
import type { TicketCardDto, TicketItemDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import { TicketAge } from './TicketAge';

export function TicketCard({
  ticket,
  canManage,
  canVoid,
  pending,
  isNew,
  onAdvance,
  onRevert,
  onCancel,
  onVoidItem,
}: {
  readonly ticket: TicketCardDto;
  readonly canManage: boolean;
  readonly canVoid: boolean;
  readonly pending: boolean;
  readonly isNew: boolean;
  readonly onAdvance: (ticket: TicketCardDto) => void;
  readonly onRevert: (ticket: TicketCardDto) => void;
  readonly onCancel: (ticket: TicketCardDto) => void;
  readonly onVoidItem: (ticket: TicketCardDto, item: TicketItemDto) => void;
}) {
  const { i18n } = useI18n();
  const pointText = ticket.round.pointLabel;
  const roundLabel =
    ticket.round.number !== null
      ? i18n.t('ops.ticket.round', { number: ticket.round.number })
      : i18n.t('ops.ticket.roundNoNumber');

  const advanceLabel =
    ticket.state === 'NEW'
      ? i18n.t('ops.ticket.start')
      : ticket.state === 'IN_PROGRESS'
        ? i18n.t('ops.ticket.markReady')
        : i18n.t('ops.ticket.markServed');

  const showRevert = canRevertTicket(ticket, canManage, canVoid);
  const showVoid = canVoidTicket(ticket, canManage, canVoid);
  const stateClass =
    ticket.state === 'NEW'
      ? styles.ticketStateAttention
      : ticket.state === 'READY'
        ? styles.ticketStateReady
        : ticket.state === 'CANCELLED'
          ? styles.ticketStateProblem
          : '';

  return (
    <article
      className={`${styles.ticketCard} ${stateClass} ${isNew ? styles.ticketCardNew : ''} ${pending ? styles.ticketCardPending : ''}`}
      aria-busy={pending || undefined}
      data-testid={`ticket-card-${ticket.id}`}
      data-ticket-state={ticket.state}
      data-round-id={ticket.roundId}
      data-new-ticket={isNew ? 'true' : undefined}
    >
      <div className={styles.ticketHeader}>
        <div>
          <strong>{pointText}</strong> <span className={ui.badge}>{roundLabel}</span>{' '}
          {isNew && (
            <span className={`${ui.badge} ${ui.badgeOk}`} data-testid="new-ticket-badge">
              {i18n.t('ops.ticket.newBadge')}
            </span>
          )}
        </div>
        <TicketAge since={ticket.createdAt} />
      </div>

      {ticket.round.note && (
        <div className={styles.noteBox} data-testid="ticket-round-note">
          <strong>{i18n.t('ops.ticket.note')}:</strong> {ticket.round.note}
        </div>
      )}

      <ul className={styles.itemList}>
        {ticket.items.map((item) => {
          const voided = item.status === 'VOIDED';
          return (
            <li
              key={item.itemNo}
              className={styles.itemRow}
              data-testid={`ticket-item-${ticket.id}-${item.itemNo}`}
              data-item-status={item.status}
            >
              <div className={styles.itemTop}>
                <span className={voided ? styles.voidedText : undefined}>
                  <strong>{i18n.number(item.quantity)} ×</strong> {item.name}
                  {item.selectionPosition !== null && (
                    <span className={ui.muted}>
                      {' '}
                      ({i18n.t('ops.ticket.ofLine', { line: item.lineName })})
                    </span>
                  )}
                </span>
                {voided ? (
                  <span className={`${ui.badge} ${ui.badgeBad}`}>
                    {i18n.t('ops.ticket.voided')}
                  </span>
                ) : (
                  showVoid && (
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                      disabled={pending}
                      onClick={() => onVoidItem(ticket, item)}
                      data-testid={`void-item-${ticket.id}-${item.itemNo}`}
                    >
                      {i18n.t('ops.ticket.voidItem')}
                    </button>
                  )
                )}
              </div>
              {item.selections.length > 0 && (
                <ul className={styles.selectionList}>
                  {item.selections.map((sel, idx) => (
                    <li key={`${sel.groupName}-${idx}`}>
                      {sel.groupName}: {sel.choiceName}
                      {sel.elsewhere ? ` (${i18n.t('ops.ticket.elsewhere')})` : ''}
                    </li>
                  ))}
                </ul>
              )}
              {item.note && (
                <div className={styles.noteBox}>
                  <strong>{i18n.t('ops.ticket.note')}:</strong> {item.note}
                </div>
              )}
              {voided && item.voidReason && (
                <div className={ui.muted}>
                  {i18n.t('ops.ticket.voided')}: {item.voidReason}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className={ui.inlineActions}>
        {canManage && (
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => onAdvance(ticket)}
            data-testid={`advance-ticket-${ticket.id}`}
          >
            {pending ? i18n.t('ops.ticket.working') : advanceLabel}
          </button>
        )}
        {showRevert && (
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => onRevert(ticket)}
            data-testid={`revert-ticket-${ticket.id}`}
          >
            {i18n.t('ops.ticket.revert')}
          </button>
        )}
        {showVoid && (
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => onCancel(ticket)}
            data-testid={`cancel-ticket-${ticket.id}`}
          >
            {i18n.t('ops.ticket.cancel')}
          </button>
        )}
      </div>
    </article>
  );
}
