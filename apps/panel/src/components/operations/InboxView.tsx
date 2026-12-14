'use client';

import type { SettlementMethod } from '@qr/domain';
import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { StreamChangedSignal } from '../../lib/live-stream';
import type { BoardCallDto, InboxDto, InboxRoundDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { CallList } from './CallList';
import { InboxRoundCard } from './InboxRoundCard';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { ReasonDialog } from './ReasonDialog';
import { SettleRoundDialog } from './SettleRoundDialog';
import { useBranchSelection } from './use-branch-selection';

type InboxDialog =
  | null
  | { readonly kind: 'reject'; readonly round: InboxRoundDto }
  | { readonly kind: 'room'; readonly round: InboxRoundDto }
  | { readonly kind: 'settle'; readonly round: InboxRoundDto };

export function InboxView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');
  const canSettle = hasPermission('orders.settle');

  const sel = useBranchSelection(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<InboxDialog>(null);

  const fetchInbox = useCallback(
    async (signal: AbortSignal) => {
      const res = await apiRequest<InboxDto>(`/branches/${sel.branchId}/inbox`, { signal });
      return res.data;
    },
    [sel.branchId],
  );

  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) =>
      sig.kind === null || sig.kind === 'ROUND' || sig.kind === 'CALL' || sig.kind === 'VISIT',
    [],
  );

  const live = useLiveView(sel.branchId, 'inbox', fetchInbox, shouldRefetch);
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

  const acceptRound = (round: InboxRoundDto) =>
    void runAction(round.id, () =>
      apiRequest(`/rounds/${round.id}/accept`, { method: 'POST', ifMatch: round.version }),
    );

  const ackCall = (call: BoardCallDto) =>
    void runAction(call.id, () =>
      apiRequest(`/calls/${call.id}/acknowledge`, { method: 'POST', ifMatch: call.version }),
    );

  const doneCall = (call: BoardCallDto) =>
    void runAction(call.id, () =>
      apiRequest(`/calls/${call.id}/done`, { method: 'POST', ifMatch: call.version }),
    );

  const handleSettle = (
    round: InboxRoundDto,
    method: SettlementMethod,
    reference: string | null,
  ) => {
    setDialog(null);
    void runAction(round.id, () =>
      apiRequest(`/rounds/${round.id}/settlement`, {
        method: 'POST',
        ifMatch: round.version,
        body: { method, amountMinor: round.totalMinor, reference },
      }),
    );
  };

  return (
    <div className={ui.stack}>
      <OperationsHeader
        title={i18n.t('ops.tab.inbox')}
        branches={sel.branches}
        branchId={sel.branchId}
        onBranchChange={sel.selectBranch}
        stream={live.stream}
      />
      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner error={actionError ?? live.error ?? sel.error} message={notice} />

      {dialog?.kind === 'reject' && (
        <ReasonDialog
          title={i18n.t('ops.inbox.rejectTitle')}
          body={i18n.t('ops.inbox.rejectBody')}
          confirmLabel={i18n.t('ops.inbox.reject')}
          pending={busyId === dialog.round.id}
          onSubmit={(reason) => {
            const target = dialog.round;
            setDialog(null);
            void runAction(target.id, () =>
              apiRequest(`/rounds/${target.id}/reject`, {
                method: 'POST',
                ifMatch: target.version,
                body: { reason },
              }),
            );
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'room' && (
        <ReasonDialog
          title={i18n.t('ops.inbox.approveRoomTitle')}
          body={i18n.t('ops.inbox.approveRoomBody')}
          confirmLabel={i18n.t('ops.inbox.approveRoom')}
          mode="reference"
          required={false}
          danger={false}
          pending={busyId === dialog.round.id}
          onSubmit={(reference) => {
            const target = dialog.round;
            setDialog(null);
            void runAction(target.id, () =>
              apiRequest(`/rounds/${target.id}/room-approval`, {
                method: 'POST',
                ifMatch: target.version,
                body: { reference: reference || null },
              }),
            );
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'settle' && (
        <SettleRoundDialog
          roundNumber={dialog.round.number}
          amountMinor={dialog.round.totalMinor}
          currency={dialog.round.currency}
          pending={busyId === dialog.round.id}
          onSubmit={(method, reference) => handleSettle(dialog.round, method, reference)}
          onCancel={() => setDialog(null)}
        />
      )}

      {sel.loadingBranches || live.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : sel.branches.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.noBranches')}</p>
      ) : (
        <div className={styles.splitGrid}>
          <section className={`${ui.card} ${ui.stack}`} data-testid="inbox-rounds-section">
            <h2 className={ui.sectionTitle}>
              {i18n.t('ops.inbox.awaitingRounds')}{' '}
              <span className={ui.badge}>{i18n.number(live.data?.rounds.length ?? 0)}</span>
            </h2>
            {(live.data?.rounds.length ?? 0) === 0 ? (
              <p className={ui.muted}>{i18n.t('ops.inbox.noRounds')}</p>
            ) : (
              live.data?.rounds.map((round) => (
                <InboxRoundCard
                  key={round.id}
                  round={round}
                  canManage={canManage}
                  canSettle={canSettle}
                  busy={busyId === round.id}
                  onAccept={acceptRound}
                  onReject={(r) => setDialog({ kind: 'reject', round: r })}
                  onApproveRoom={(r) => setDialog({ kind: 'room', round: r })}
                  onSettle={(r) => setDialog({ kind: 'settle', round: r })}
                />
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
