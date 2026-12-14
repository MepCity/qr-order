'use client';

import { LIVE_TICKET_STATES } from '@qr/domain';
import { useCallback, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { StreamChangedSignal } from '../../lib/live-stream';
import { groupBoardTickets } from '../../lib/ops-helpers';
import type { StationBoardDto, TicketCardDto, TicketItemDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { ReasonDialog } from './ReasonDialog';
import { StockOutsSection } from './StockOutsSection';
import { TicketCard } from './TicketCard';
import { useBranchSelection } from './use-branch-selection';
import { useNewTicketAlert } from './use-new-ticket-alert';

type TicketDialog =
  | null
  | { readonly kind: 'cancel'; readonly ticket: TicketCardDto }
  | { readonly kind: 'void-item'; readonly ticket: TicketCardDto; readonly item: TicketItemDto };

export function StationBoardView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');
  const canVoid = hasPermission('orders.void');

  const sel = useBranchSelection(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<TicketDialog>(null);

  const fetchBoard = useCallback(
    async (signal: AbortSignal) => {
      const qs = sel.stationId ? `?station=${encodeURIComponent(sel.stationId)}` : '';
      const res = await apiRequest<StationBoardDto>(`/branches/${sel.branchId}/board${qs}`, {
        signal,
      });
      return res.data;
    },
    [sel.branchId, sel.stationId],
  );

  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) => {
      if (sig.kind === 'STOCK' || sig.kind === 'STATION') {
        void sel.reloadStations();
        return sig.kind === 'STATION';
      }
      if (
        sig.kind === 'TICKET' &&
        sel.stationId &&
        sig.stationId &&
        sig.stationId !== sel.stationId
      ) {
        return false;
      }
      return sig.kind === null || sig.kind === 'TICKET' || sig.kind === 'ROUND';
    },
    [sel],
  );

  const viewKey = `board:${sel.stationId ?? 'all'}`;
  const live = useLiveView(sel.branchId, viewKey, fetchBoard, shouldRefetch);
  const alert = useNewTicketAlert(
    live.data?.tickets,
    `${sel.branchId ?? ''}:${sel.stationId ?? ''}`,
  );

  const runTicketAction = async (ticket: TicketCardDto, fn: () => Promise<unknown>) => {
    if (busyId) return;
    setBusyId(ticket.id);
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

  const columns = useMemo(() => groupBoardTickets(live.data?.tickets ?? []), [live.data]);
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';

  return (
    <div className={ui.stack}>
      <OperationsHeader
        title={i18n.t('ops.tab.station')}
        branches={sel.branches}
        branchId={sel.branchId}
        onBranchChange={sel.selectBranch}
        stations={sel.stations}
        stationId={sel.stationId}
        onStationChange={sel.selectStation}
        stream={live.stream}
        extra={
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            aria-pressed={alert.soundOn}
            onClick={alert.toggleSound}
            data-testid="sound-toggle-btn"
          >
            {alert.soundOn ? i18n.t('ops.soundEnabled') : i18n.t('ops.soundEnable')}
          </button>
        }
      />

      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner error={actionError ?? live.error ?? sel.error} message={notice} />

      {dialog?.kind === 'cancel' && (
        <ReasonDialog
          title={i18n.t('ops.ticket.cancelTitle')}
          body={i18n.t('ops.ticket.cancelBody')}
          confirmLabel={i18n.t('ops.ticket.cancel')}
          pending={busyId === dialog.ticket.id}
          onSubmit={(reason) => {
            const target = dialog.ticket;
            setDialog(null);
            void runTicketAction(target, () =>
              apiRequest(`/tickets/${target.id}/cancel`, {
                method: 'POST',
                ifMatch: target.version,
                body: { reason },
              }),
            );
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'void-item' && (
        <ReasonDialog
          title={i18n.t('ops.ticket.voidItemTitle')}
          body={i18n.t('ops.ticket.voidItemBody', { name: dialog.item.name })}
          confirmLabel={i18n.t('ops.ticket.voidItem')}
          pending={busyId === dialog.ticket.id}
          onSubmit={(reason) => {
            const { ticket, item } = dialog;
            setDialog(null);
            void runTicketAction(ticket, () =>
              apiRequest(`/tickets/${ticket.id}/items/${item.itemNo}/void`, {
                method: 'POST',
                ifMatch: ticket.version,
                body: { reason },
              }),
            );
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {sel.loadingBranches || live.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : sel.branches.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.noBranches')}</p>
      ) : (
        <>
          <div className={styles.boardGrid} data-testid="station-board">
            {LIVE_TICKET_STATES.map((state) => (
              <section key={state} className={styles.column} data-testid={`board-col-${state}`}>
                <h2 className={styles.columnHeader}>
                  <span>{i18n.t(`ops.col.${state}`)}</span>
                  <span className={ui.badge}>{i18n.number(columns[state].length)}</span>
                </h2>
                {columns[state].length === 0 ? (
                  <p className={ui.muted}>{i18n.t('ops.col.empty')}</p>
                ) : (
                  columns[state].map((ticket) => (
                    <TicketCard
                      key={ticket.id}
                      ticket={ticket}
                      canManage={canManage}
                      canVoid={canVoid}
                      pending={busyId === ticket.id}
                      isNew={alert.newIds.has(ticket.id)}
                      onAdvance={(t) =>
                        void runTicketAction(t, () =>
                          apiRequest(`/tickets/${t.id}/advance`, {
                            method: 'POST',
                            ifMatch: t.version,
                          }),
                        )
                      }
                      onRevert={(t) =>
                        void runTicketAction(t, () =>
                          apiRequest(`/tickets/${t.id}/revert`, {
                            method: 'POST',
                            ifMatch: t.version,
                          }),
                        )
                      }
                      onCancel={(t) => setDialog({ kind: 'cancel', ticket: t })}
                      onVoidItem={(t, item) => setDialog({ kind: 'void-item', ticket: t, item })}
                    />
                  ))
                )}
              </section>
            ))}
          </div>

          {sel.branchId && (
            <StockOutsSection
              branchId={sel.branchId}
              defaultLocale={defaultLocale}
              stockOuts={sel.stockOuts}
              canManage={canManage}
              onChanged={sel.reloadStations}
            />
          )}
        </>
      )}
    </div>
  );
}
