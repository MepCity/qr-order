'use client';

import { localize, type SettlementMethod } from '@qr/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { StreamChangedSignal } from '../../lib/live-stream';
import type { OpenVisitsDto, RoundDetailDto, VisitDetailDto } from '../../lib/ops-types';
import { useLiveView } from '../../lib/use-live-view';
import { ErrorBanner, TruncatedNotice } from '../Feedback';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { OpenVisitForm } from './OpenVisitForm';
import styles from './Operations.module.css';
import { OperationsHeader } from './OperationsHeader';
import { useBranchSelection } from './use-branch-selection';
import { VisitDetailPanel } from './VisitDetailPanel';

export function ChecksView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canManage = hasPermission('orders.manage');
  const canVoid = hasPermission('orders.void');
  const canSettle = hasPermission('orders.settle');

  const sel = useBranchSelection(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<VisitDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [openingNew, setOpeningNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);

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

  const loadDetail = useCallback(async (visitId: string | null) => {
    if (!visitId) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    try {
      const { data } = await apiRequest<VisitDetailDto>(`/visits/${visitId}`);
      setDetail(data);
    } catch (err) {
      setActionError(err);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    setSelectedId(null);
    setDetail(null);
    setOpeningNew(false);
  }, [sel.branchId]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, live.data?.seq, loadDetail]);

  const visits = useMemo(() => live.data?.visits ?? [], [live.data]);
  const openPointIds = useMemo(() => new Set(visits.map((v) => v.pointId)), [visits]);
  const currency = sel.activeBranch?.currency ?? 'TRY';
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';
  const selectedRow = visits.find((v) => v.id === selectedId) ?? null;

  const runAction = async (fn: () => Promise<unknown>, clearOnDone = false) => {
    if (busy) return;
    setBusy(true);
    setActionError(undefined);
    setNotice(null);
    try {
      await fn();
      if (clearOnDone) {
        setSelectedId(null);
        setDetail(null);
      }
      await live.reload();
      if (!clearOnDone && selectedId) await loadDetail(selectedId);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        setNotice(i18n.t('ops.updatedElsewhere'));
        await live.reload();
        if (selectedId) await loadDetail(selectedId);
      } else setActionError(err);
    } finally {
      setBusy(false);
    }
  };

  const closeVisit = (reason: string | null, force: boolean) => {
    if (!detail) return;
    void runAction(
      () =>
        apiRequest(`/visits/${detail.visit.id}/close`, {
          method: 'POST',
          ifMatch: detail.visit.version,
          body: { reason, force },
        }),
      true,
    );
  };
  const cancelRound = (r: RoundDetailDto, reason: string) =>
    void runAction(() =>
      apiRequest(`/rounds/${r.id}/cancel`, {
        method: 'POST',
        ifMatch: r.version,
        body: { reason },
      }),
    );
  const settleRound = (r: RoundDetailDto, method: SettlementMethod, reference: string | null) =>
    void runAction(() =>
      apiRequest(`/rounds/${r.id}/settlement`, {
        method: 'POST',
        ifMatch: r.version,
        body: { method, amountMinor: r.dueMinor, reference },
      }),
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
      <ErrorBanner error={actionError ?? live.error ?? sel.error} message={notice} />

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
            {detailLoading && !detail ? (
              <p className={ui.muted}>{i18n.t('app.loading')}</p>
            ) : detail ? (
              <VisitDetailPanel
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
