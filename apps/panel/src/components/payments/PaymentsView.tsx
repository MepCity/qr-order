'use client';

import { localize, PAYMENT_STATES, type PaymentState } from '@qr/domain';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { paymentStateLabelKey } from '../../lib/payment-helpers';
import { ErrorBanner, SuccessBanner, TruncatedNotice } from '../Feedback';
import styles from '../operations/Operations.module.css';
import { OperationsHeader } from '../operations/OperationsHeader';
import { useBranchSelection } from '../operations/use-branch-selection';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { PaymentDetailPanel } from './PaymentDetailPanel';
import { usePaymentDetail } from './use-payment-detail';
import { usePaymentsActions } from './use-payments-actions';
import { usePaymentsList } from './use-payments-list';

export function PaymentsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canRead = hasPermission('payments.read');
  const canRefund = hasPermission('payments.refund');
  const sel = useBranchSelection(false);

  // null: the branch's current business day, as the list answer names it (G-5).
  const [day, setDay] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<PaymentState | ''>('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    setDay(null);
    setSelectedId(null);
  }, [sel.branchId]);
  useEffect(() => setSelectedId(null), [day, stateFilter]);

  const list = usePaymentsList(sel.branchId, canRead, day, stateFilter);
  const { live, snapshot, items, nextCursor } = list;
  const detail = usePaymentDetail(canRead ? selectedId : null, snapshot?.seq);
  const reloadAll = useCallback(
    () => Promise.all([live.reload(), detail.reload()]).then(() => undefined),
    [live, detail],
  );
  const actions = usePaymentsActions(() => detail.data, reloadAll);
  const shownDay = day ?? snapshot?.day ?? '';
  const defaultLocale = sel.activeBranch?.defaultLocale ?? 'tr';

  if (!canRead) {
    return (
      <div className={ui.card} data-testid="payments-no-permission">
        <h1 className={ui.pageTitle}>{i18n.t('payments.title')}</h1>
        <p className={ui.muted}>{i18n.t('payments.noPermission')}</p>
      </div>
    );
  }

  return (
    <div className={ui.stack} data-testid="payments-page">
      <OperationsHeader
        title={i18n.t('payments.title')}
        branches={sel.branches}
        branchId={sel.branchId}
        onBranchChange={sel.selectBranch}
        stream={live.stream}
        extra={
          <div className={ui.inlineActions}>
            <input
              type="date"
              aria-label={i18n.t('payments.day')}
              className={ui.input}
              value={shownDay}
              onChange={(e) => setDay(e.target.value || null)}
              data-testid="payments-day-input"
            />
            {day !== null && (
              <button
                type="button"
                className={ui.button}
                onClick={() => setDay(null)}
                data-testid="payments-today-btn"
              >
                {i18n.t('payments.today')}
              </button>
            )}
            <select
              aria-label={i18n.t('payments.state')}
              className={ui.select}
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as PaymentState | '')}
              data-testid="payments-state-select"
            >
              <option value="">{i18n.t('payments.allStates')}</option>
              {PAYMENT_STATES.map((st) => (
                <option key={st} value={st}>
                  {i18n.t(paymentStateLabelKey(st))}
                </option>
              ))}
            </select>
          </div>
        }
      />
      <TruncatedNotice truncated={sel.truncated} />
      <ErrorBanner
        error={actions.actionError ?? detail.error ?? list.moreError ?? live.error ?? sel.error}
        message={actions.notice}
      />
      {live.error !== undefined && (
        <div>
          <button type="button" className={ui.button} onClick={() => void live.reload()}>
            {i18n.t('action.reload')}
          </button>
        </div>
      )}
      <SuccessBanner message={actions.success} />

      {sel.loadingBranches || (live.loading && items.length === 0) ? (
        <p className={ui.muted}>{i18n.t('payments.loading')}</p>
      ) : (
        <div className={styles.splitGrid}>
          <section className={`${ui.card} ${ui.stack}`} data-testid="payments-list">
            {items.length === 0 ? (
              <p className={ui.muted}>{i18n.t('payments.empty')}</p>
            ) : (
              items.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`${styles.visitItem} ${selectedId === p.id ? styles.visitItemActive : ''}`}
                  onClick={() => setSelectedId(p.id)}
                  aria-pressed={selectedId === p.id}
                  data-testid={`payment-row-${p.id}`}
                >
                  <div className={styles.itemTop}>
                    <strong>{p.orderCode}</strong>
                    <span className={ui.inlineActions}>
                      {p.inProgress && (
                        <span
                          className={`${ui.badge} ${ui.badgeWarn}`}
                          data-testid={`payment-row-in-progress-${p.id}`}
                        >
                          {i18n.t('payments.inProgress')}
                        </span>
                      )}
                      <span className={ui.badge}>{i18n.t(paymentStateLabelKey(p.state))}</span>
                    </span>
                  </div>
                  <div className={ui.muted}>
                    {i18n.money(
                      p.capturedMinor ?? p.amountMinor,
                      p.capturedMinor !== null ? (p.capturedCurrency ?? p.currency) : p.currency,
                    )}{' '}
                    · {i18n.t(`payments.scope.${p.scope}`)} · {i18n.dateTime(p.createdAt)}
                  </div>
                </button>
              ))
            )}
            {nextCursor && (
              <button
                type="button"
                className={ui.button}
                disabled={list.loadingMore}
                onClick={() => void list.loadMore()}
                data-testid="payments-load-more"
              >
                {i18n.t('payments.loadMore')}
              </button>
            )}
          </section>
          <div>
            {detail.loading && !detail.data ? (
              <p className={ui.muted}>{i18n.t('app.loading')}</p>
            ) : detail.data ? (
              <PaymentDetailPanel
                key={detail.data.id}
                payment={detail.data}
                pointLabel={localize(detail.data.pointLabel, i18n.ui, defaultLocale)}
                canRefund={canRefund}
                busy={actions.busy}
                onRequestRefund={actions.requestRefund}
                onResolveRefund={actions.resolveRefund}
              />
            ) : (
              <div className={ui.card}>
                <p className={ui.muted}>{i18n.t('payments.selectHint')}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
