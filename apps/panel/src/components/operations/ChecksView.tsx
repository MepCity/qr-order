'use client';

import { localize, type SettlementMethod } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import type { StreamChangedSignal } from '../../lib/live-stream';
import type { OpenVisitsDto, RoundDetailDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { OpenVisitForm } from './OpenVisitForm';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { useBranchSelection } from './use-branch-selection';
import { useOpsAction } from './use-ops-action';
import { useVisitDetail } from './use-visit-detail';
import { VisitDetailPanel } from './VisitDetailPanel';

export function ChecksView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');
  const canVoid = hasPermission('orders.void');
  const canSettle = hasPermission('orders.settle');

  const sel = useBranchSelection(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openingNew, setOpeningNew] = useState(false);

  const fetchVisits = useCallback(
    async (signal: AbortSignal) => {
      const res = await apiRequest<OpenVisitsDto>(`/branches/${sel.branchId}/visits`, { signal });
      return res.data;
    },
    [sel.branchId],
  );

  const shouldRefetch = useCallback(
    (sig: StreamChangedSignal) =>
      sig.kind === null || ['VISIT', 'ROUND', 'TICKET', 'CALL'].includes(sig.kind),
    [],
  );

  const live = useLiveView(sel.branchId, 'visits', fetchVisits, shouldRefetch);

  // The detail follows the selection and every live change; only the selected visit's answer is
  // ever shown, so actions below always address the visit on screen.
  const visitDetail = useVisitDetail(selectedId, live.data?.seq);
  const detail = visitDetail.detail;
  const action = useOpsAction(live.reload);
  const busy = action.busyId !== null;

  useEffect(() => {
    setSelectedId(null);
    setOpeningNew(false);
  }, [sel.branchId]);

  const visits = useMemo(() => live.data?.visits ?? [], [live.data]);
  const openPointIds = useMemo(() => new Set(visits.map((v) => v.pointId)), [visits]);
  const currency = sel.activeBranch?.currency ?? 'TRY';
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';
  const selectedRow = visits.find((v) => v.id === selectedId) ?? null;

  const closeVisit = (reason: string | null, force: boolean) => {
    if (!detail || detail.visit.id !== selectedId) return;
    const { id, version } = detail.visit;
    void action.run(
      id,
      () =>
        apiRequest(`/visits/${id}/close`, {
          method: 'POST',
          ifMatch: version,
          body: { reason, force },
        }),
      () => {
        setSelectedId((current) => (current === id ? null : current));
        return Promise.resolve();
      },
    );
  };
  const cancelRound = (r: RoundDetailDto, reason: string) =>
    void action.run(
      r.id,
      () =>
        apiRequest(`/rounds/${r.id}/cancel`, {
          method: 'POST',
          ifMatch: r.version,
          body: { reason },
        }),
      visitDetail.reload,
    );
  const settleRound = (r: RoundDetailDto, method: SettlementMethod, reference: string | null) =>
    void action.run(
      r.id,
      () =>
        apiRequest(`/rounds/${r.id}/settlement`, {
          method: 'POST',
          ifMatch: r.version,
          body: { method, amountMinor: r.dueMinor, reference },
        }),
      visitDetail.reload,
    );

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
        error={action.actionError ?? visitDetail.error ?? live.error ?? sel.error}
        message={action.notice}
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
                    <span className={ui.badge}>{v.mode}</span>
                  </div>
                  <div className={ui.muted}>
                    {i18n.t('ops.checks.spend')}: {i18n.money(v.spendMinor, currency)} ·{' '}
                    {i18n.t('ops.checks.due')}: {i18n.money(v.dueMinor, currency)}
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
                currency={currency}
                pointLabel={
                  selectedRow
                    ? localize(selectedRow.pointLabel, i18n.ui, defaultLocale)
                    : detail.visit.pointId
                }
                canManage={canManage}
                canVoid={canVoid}
                canSettle={canSettle}
                busy={busy}
                onCloseVisit={closeVisit}
                onCancelRound={cancelRound}
                onSettleRound={settleRound}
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
