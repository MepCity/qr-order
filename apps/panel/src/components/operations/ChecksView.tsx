'use client';

import { localize } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { StreamChangedSignal } from '../../lib/live-stream';
import type { OpenVisitsDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { OpenVisitForm } from './OpenVisitForm';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { useBranchSelection } from './use-branch-selection';
import { useChecksActions } from './use-checks-actions';
import { useVisitDetail } from './use-visit-detail';
import { useVisitPayments } from './use-visit-payments';
import { VisitDetailPanel } from './VisitDetailPanel';

export function ChecksView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');
  const canVoid = hasPermission('orders.void');
  const canSettle = hasPermission('orders.settle');
  const canRefund = hasPermission('payments.refund');
  const canReadPayments = hasPermission('payments.read');

  const sel = useBranchSelection(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openingNew, setOpeningNew] = useState(false);

  const fetchVisits = useCallback(
    async (signal: AbortSignal) =>
      (await apiRequest<OpenVisitsDto>(`/branches/${sel.branchId}/visits`, { signal })).data,
    [sel.branchId],
  );
  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) =>
      sig.kind === null || ['VISIT', 'ROUND', 'TICKET', 'CALL', 'PAYMENT'].includes(sig.kind),
    [],
  );

  const live = useLiveView(sel.branchId, 'visits', fetchVisits, shouldRefetch);
  const visitDetail = useVisitDetail(selectedId, live.data?.seq);
  const visitPayments = useVisitPayments(sel.branchId, selectedId, canReadPayments, live.data?.seq);
  const detail = visitDetail.detail;
  const onVisitClosed = useCallback(
    (id: string) => setSelectedId((current) => (current === id ? null : current)),
    [],
  );
  const actions = useChecksActions({
    selectedId,
    detail,
    reloadVisits: live.reload,
    reloadDetail: visitDetail.reload,
    onVisitClosed,
  });

  useEffect(() => {
    setSelectedId(null);
    setOpeningNew(false);
  }, [sel.branchId]);

  const visits = useMemo(() => live.data?.visits ?? [], [live.data]);
  const openPointIds = useMemo(() => new Set(visits.map((v) => v.pointId)), [visits]);
  const currency = sel.activeBranch?.currency ?? 'TRY';
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';
  const selectedRow = visits.find((v) => v.id === selectedId) ?? null;

  return (
    <div className={ui.stack}>
      <OperationsHeader
        title={i18n.t('ops.tab.checks')}
        branches={sel.branches}
        branchId={sel.branchId}
        onBranchChange={sel.selectBranch}
        stream={live.stream}
        extra={
          canManage && sel.branchId ? (
            <button
              type="button"
              className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
              onClick={() => setOpeningNew((v) => !v)}
              data-testid="open-visit-btn"
            >
              {i18n.t('ops.checks.openNew')}
            </button>
          ) : undefined
        }
      />
      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner
        error={
          actions.actionError ?? visitDetail.error ?? visitPayments.error ?? live.error ?? sel.error
        }
        message={actions.notice}
      />
      {openingNew && sel.branchId && (
        <OpenVisitForm
          branchId={sel.branchId}
          defaultLocale={defaultLocale}
          openPointIds={openPointIds}
          onOpened={async (visit) => {
            setOpeningNew(false);
            setSelectedId(visit.id);
            await live.reload();
          }}
          onCancel={() => setOpeningNew(false)}
        />
      )}
      {sel.loadingBranches || live.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : sel.branches.length === 0 ? (
        <p className={ui.muted}>{i18n.t('ops.noBranches')}</p>
      ) : (
        <div className={styles.splitGrid}>
          <section className={`${ui.card} ${ui.stack}`} data-testid="open-visits-list">
            <h2 className={ui.sectionTitle}>
              {i18n.t('ops.checks.openVisits')}{' '}
              <span className={ui.badge}>{i18n.number(visits.length)}</span>
            </h2>
            {visits.length === 0 ? (
              <p className={ui.muted}>{i18n.t('ops.checks.noOpen')}</p>
            ) : (
              visits.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`${styles.visitItem} ${selectedId === v.id ? styles.visitItemActive : ''}`}
                  onClick={() => setSelectedId(v.id)}
                  data-testid={`visit-row-${v.id}`}
                >
                  <div className={styles.itemTop}>
                    <strong>{localize(v.pointLabel, i18n.ui, defaultLocale)}</strong>
                    <span className={ui.badgeData}>{v.mode}</span>
                  </div>
                  <div className={ui.muted}>
                    {i18n.t('ops.checks.spend')}: {i18n.money(v.spendMinor, v.currency ?? currency)}{' '}
                    · {i18n.t('ops.checks.due')}: {i18n.money(v.dueMinor, v.currency ?? currency)}
                  </div>
                  <div className={ui.muted}>
                    {i18n.t('ops.checks.busyCounts', {
                      awaiting: v.awaitingRounds,
                      tickets: v.liveTickets,
                      calls: v.openCalls,
                    })}
                  </div>
                </button>
              ))
            )}
          </section>
          <div>
            {visitDetail.loading && !detail ? (
              <p className={ui.muted}>{i18n.t('app.loading')}</p>
            ) : detail ? (
              <VisitDetailPanel
                key={detail.visit.id}
                detail={detail}
                currency={detail.currency ?? detail.rounds[0]?.currency ?? currency}
                pointLabel={
                  selectedRow
                    ? localize(selectedRow.pointLabel, i18n.ui, defaultLocale)
                    : detail.visit.pointId
                }
                visitPayments={visitPayments.payments}
                pendingForceSettle={actions.pendingForce}
                canManage={canManage}
                canVoid={canVoid}
                canSettle={canSettle}
                canRefund={canRefund}
                busy={actions.busy}
                onCloseVisit={actions.closeVisit}
                onCancelRound={actions.cancelRound}
                onSettleRound={(r, m, ref) => actions.settleRound(r, m, ref, false)}
                onConfirmForceSettle={actions.confirmForceSettle}
                onCancelForceSettle={actions.clearPendingForce}
                onManualRefund={actions.manualRefundRound}
              />
            ) : (
              <div className={ui.card}>
                <p className={ui.muted}>{i18n.t('ops.checks.selectVisit')}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
