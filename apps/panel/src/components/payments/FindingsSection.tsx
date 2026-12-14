'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { findingKindLabelKey, findingNeedsResolution } from '../../lib/payment-helpers';
import type {
  AdminPaymentDetailDto,
  AdminRefundDto,
  ReconciliationFindingDto,
} from '../../lib/payment-types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';
import { ResolveRefundDialog } from './ResolveRefundDialog';
import { usePaymentsActions } from './use-payments-actions';

/**
 * The reconciliation findings of one branch and business day, filtered by the API. A refund with
 * an unknown outcome (REFUND_UNRESOLVED) opens the resolve dialog for that refund.
 */
export function FindingsSection({
  branchId,
  day,
  canResolve,
}: {
  readonly branchId: string;
  readonly day: string;
  readonly canResolve: boolean;
}) {
  const { i18n } = useI18n();
  const list = usePaginatedList<ReconciliationFindingDto>(
    '/findings',
    { branchId, day },
    (f) => f.id,
    { limit: 25 },
  );
  const [resolving, setResolving] = useState<AdminRefundDto | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const reload = useCallback(() => list.reload(), [list]);
  const actions = usePaymentsActions(() => null, reload);

  const openResolve = async (paymentId: string, refundId: string) => {
    setOpening(refundId);
    actions.setActionError(undefined);
    actions.setNotice(null);
    try {
      const { data } = await apiRequest<AdminPaymentDetailDto>(
        `/payments/${encodeURIComponent(paymentId)}`,
      );
      const refund = data.refunds.find((r) => r.id === refundId && r.state === 'UNKNOWN');
      if (refund) setResolving(refund);
      else actions.setNotice(i18n.t('finding.resolveGone'));
    } catch (err) {
      actions.setActionError(err);
    } finally {
      setOpening(null);
    }
  };

  return (
    <section className={`${ui.card} ${ui.stack}`} data-testid="day-end-findings">
      <h2 className={ui.sectionTitle}>{i18n.t('dayEnd.findingsTitle')}</h2>
      <ErrorBanner error={actions.actionError ?? list.error} message={actions.notice} />
      <SuccessBanner message={actions.success} />
      {resolving && (
        <ResolveRefundDialog
          target={i18n.t('payments.resolveTarget', {
            amount: i18n.money(resolving.amountMinor, resolving.currency),
            created: i18n.dateTime(resolving.createdAt),
          })}
          pending={actions.busy}
          onSubmit={(outcome, reason) => {
            void actions.resolveRefund(resolving, outcome, reason).then((done) => {
              if (done) setResolving(null);
            });
          }}
          onCancel={() => setResolving(null)}
        />
      )}
      {list.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : list.items.length === 0 ? (
        <p className={ui.muted}>{i18n.t('dayEnd.findingsEmpty')}</p>
      ) : (
        <>
          <ul className={styles.itemList}>
            {list.items.map((f) => (
              <li
                key={f.id}
                className={styles.itemTop}
                data-testid={`finding-row-${f.id}`}
                data-finding-kind={f.kind}
              >
                <div>
                  <span className={`${ui.badge} ${ui.badgeWarn}`}>
                    {i18n.t(findingKindLabelKey(f.kind))}
                  </span>
                  {f.businessDay && <span className={ui.muted}> · {f.businessDay}</span>}
                  {f.providerRef && <span className={ui.muted}> · {f.providerRef}</span>}
                </div>
                <span className={ui.inlineActions}>
                  <span className={ui.muted}>{i18n.dateTime(f.createdAt)}</span>
                  {canResolve && findingNeedsResolution(f) && f.paymentId && (
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      disabled={actions.busy || opening !== null}
                      onClick={() => void openResolve(f.paymentId ?? '', f.refundId)}
                      data-testid={`finding-resolve-btn-${f.id}`}
                    >
                      {i18n.t('payments.resolveBtn')}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {list.nextCursor && (
            <div>
              <button
                type="button"
                className={ui.button}
                disabled={list.loadingMore}
                onClick={() => void list.loadMore()}
                data-testid="findings-load-more"
              >
                {i18n.t('payments.loadMore')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
