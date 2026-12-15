'use client';

import { localize } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import type { BoardCallDto } from '../../lib/ops-types';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import { TicketAge } from './TicketAge';

export function CallList({
  calls,
  defaultLocale,
  canManage,
  busyId,
  onAcknowledge,
  onDone,
}: {
  readonly calls: readonly BoardCallDto[];
  readonly defaultLocale: string;
  readonly canManage: boolean;
  readonly busyId: string | null;
  readonly onAcknowledge: (call: BoardCallDto) => void;
  readonly onDone: (call: BoardCallDto) => void;
}) {
  const { i18n } = useI18n();

  return (
    <section className={`${ui.card} ${ui.stack}`} data-testid="calls-section">
      <h2 className={ui.sectionTitle}>
        {i18n.t('ops.pass.calls')} <span className={ui.badge}>{i18n.number(calls.length)}</span>
      </h2>
      {calls.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.pass.noCalls')}</p>
      ) : (
        <div className={ui.stack}>
          {calls.map((call) => {
            const busy = busyId === call.id;
            return (
              <article
                key={call.id}
                className={`${styles.ticketCard} ${call.state === 'ACKNOWLEDGED' ? styles.ticketStateReady : styles.ticketStateAttention} ${busy ? styles.ticketCardPending : ''}`}
                aria-busy={busy || undefined}
                data-testid={`call-card-${call.id}`}
                data-call-state={call.state}
              >
                <div className={styles.ticketHeader}>
                  <div>
                    <strong>{localize(call.pointLabel, i18n.ui, defaultLocale)}</strong>{' '}
                    <span className={ui.badge}>{i18n.t(`ops.call.${call.kind}`)}</span>{' '}
                    <span
                      className={`${ui.badge} ${call.state === 'ACKNOWLEDGED' ? ui.badgeOk : ui.badgeWarn}`}
                    >
                      {i18n.t(`ops.call.${call.state}`)}
                    </span>
                  </div>
                  <TicketAge since={call.createdAt} />
                </div>
                {canManage && (
                  <div className={ui.inlineActions}>
                    {call.state === 'OPEN' && (
                      <button
                        type="button"
                        className={`${ui.button} ${styles.touchBtn}`}
                        disabled={busy}
                        onClick={() => onAcknowledge(call)}
                        data-testid={`ack-call-${call.id}`}
                      >
                        {busy ? i18n.t('ops.ticket.working') : i18n.t('ops.call.acknowledge')}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
                      disabled={busy}
                      onClick={() => onDone(call)}
                      data-testid={`done-call-${call.id}`}
                    >
                      {busy ? i18n.t('ops.ticket.working') : i18n.t('ops.call.done')}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
