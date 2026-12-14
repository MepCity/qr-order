'use client';

import { useCallback, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { StreamChangedSignal } from '../../lib/live-stream';
import { groupReadyByPoint } from '../../lib/ops-helpers';
import type { BoardCallDto, PassBoardDto, TicketCardDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { CallList } from './CallList';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { TicketAge } from './TicketAge';
import { useBranchSelection } from './use-branch-selection';

export function PassBoardView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');

  const sel = useBranchSelection(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchPass = useCallback(
    async (signal: AbortSignal) => {
      const res = await apiRequest<PassBoardDto>(`/branches/${sel.branchId}/pass`, { signal });
      return res.data;
    },
    [sel.branchId],
  );

  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) =>
      sig.kind === null || sig.kind === 'TICKET' || sig.kind === 'CALL' || sig.kind === 'VISIT',
    [],
  );

  const live = useLiveView(sel.branchId, 'pass', fetchPass, shouldRefetch);
  const groups = useMemo(() => groupReadyByPoint(live.data?.tickets ?? []), [live.data]);
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    if (busyId) return;
    setBusyId(id);
    setActionError(undefined);
    setNotice(null);
    try {
      await fn();
      await live.reload();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        setNotice(i18n.t('ops.updatedElsewhere'));
        await live.reload();
      } else {
        setActionError(err);
      }
    } finally {
      setBusyId(null);
    }
  };

  const serveTicket = (ticket: TicketCardDto) =>
    void runAction(ticket.id, () =>
      apiRequest(`/tickets/${ticket.id}/advance`, { method: 'POST', ifMatch: ticket.version }),
    );

  const ackCall = (call: BoardCallDto) =>
    void runAction(call.id, () =>
      apiRequest(`/calls/${call.id}/acknowledge`, { method: 'POST', ifMatch: call.version }),
    );

  const doneCall = (call: BoardCallDto) =>
    void runAction(call.id, () =>
      apiRequest(`/calls/${call.id}/done`, { method: 'POST', ifMatch: call.version }),
    );

  return (
    <div className={ui.stack}>
      <OperationsHeader
        title={i18n.t('ops.tab.pass')}
        branches={sel.branches}
        branchId={sel.branchId}
        onBranchChange={sel.selectBranch}
        stream={live.stream}
      />

      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner error={actionError ?? live.error ?? sel.error} message={notice} />

      {sel.loadingBranches || live.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : sel.branches.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.noBranches')}</p>
      ) : (
        <div className={styles.splitGrid}>
          <section className={`${ui.card} ${ui.stack}`} data-testid="pass-tickets-section">
            <h2 className={ui.sectionTitle}>
              {i18n.t('ops.pass.readyTickets')}{' '}
              <span className={ui.badge}>{i18n.number(live.data?.tickets.length ?? 0)}</span>
            </h2>
            {groups.length === 0 ? (
              <p className={ui.muted}>{i18n.t('ops.pass.noReady')}</p>
            ) : (
              groups.map((group) => (
                <div
                  key={group.pointId}
                  className={ui.stack}
                  data-testid={`pass-point-${group.pointId}`}
                >
                  <h3>{group.pointLabel}</h3>
                  {group.tickets.map((ticket) => {
                    const busy = busyId === ticket.id;
                    return (
                      <article
                        key={ticket.id}
                        className={`${styles.ticketCard} ${busy ? styles.ticketCardPending : ''}`}
                        aria-busy={busy || undefined}
                        data-testid={`pass-ticket-${ticket.id}`}
                      >
                        <div className={styles.ticketHeader}>
                          <strong>
                            {ticket.round.number !== null
                              ? i18n.t('ops.ticket.round', { number: ticket.round.number })
                              : i18n.t('ops.ticket.roundNoNumber')}
                          </strong>
                          <TicketAge since={ticket.readyAt ?? ticket.createdAt} />
                        </div>
                        <ul className={styles.itemList}>
                          {ticket.items.map((item) => (
                            <li
                              key={item.itemNo}
                              className={item.status === 'VOIDED' ? styles.voidedText : undefined}
                            >
                              {i18n.number(item.quantity)} × {item.name}
                              {item.status === 'VOIDED' && ` (${i18n.t('ops.ticket.voided')})`}
                            </li>
                          ))}
                        </ul>
                        {canManage && (
                          <button
                            type="button"
                            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
                            disabled={busy}
                            onClick={() => serveTicket(ticket)}
                            data-testid={`serve-ticket-${ticket.id}`}
                          >
                            {busy ? i18n.t('ops.ticket.working') : i18n.t('ops.ticket.markServed')}
                          </button>
                        )}
                      </article>
                    );
                  })}
                </div>
              ))
            )}
          </section>

          <CallList
            calls={live.data?.calls ?? []}
            defaultLocale={defaultLocale}
            canManage={canManage}
            busyId={busyId}
            onAcknowledge={ackCall}
            onDone={doneCall}
          />
        </div>
      )}
    </div>
  );
}
