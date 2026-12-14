'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import {
  findingClosed,
  findingKindLabelKey,
  findingNeedsResolution,
} from '../../lib/payment-helpers';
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

/** Which findings a section lists: a branch's of one business day, or the account's own. */
export type FindingsScope =
  | { readonly kind: 'branch'; readonly branchId: string; readonly day: string }
  | { readonly kind: 'account' };

/**
 * Reconciliation findings, filtered by the API: those of one branch and business day, or those
 * about the payment account alone (no branch: account-level, every day, newest first). A refund
 * with an unknown outcome (REFUND_UNRESOLVED) opens the resolve dialog for that refund; once the
 * refund is settled the finding reads as closed.
 */
export function FindingsSection({
  scope,
  canResolve,
  onResolved,
}: {
  readonly scope: FindingsScope;
  readonly canResolve: boolean;
  readonly onResolved?: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const account = scope.kind === 'account';
  const params: Readonly<Record<string, string>> =
    scope.kind === 'account' ? { level: 'account' } : { branchId: scope.branchId, day: scope.day };
  const prefix = account ? 'account-finding' : 'finding';
  const list = usePaginatedList<ReconciliationFindingDto>('/findings', params, (f) => f.id, {
    limit: 25,
  });
  const [resolving, setResolving] = useState<AdminRefundDto | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const reload = useCallback(async () => {
    await Promise.all([list.reload(), onResolved?.()]);
  }, [list, onResolved]);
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
      else {
        actions.setNotice(i18n.t('finding.resolveGone'));
        await reload();
      }
    } catch (err) {
      actions.setActionError(err);
    } finally {
      setOpening(null);
    }
  };

  return (
    <section
      className={`${ui.card} ${ui.stack}`}
      data-testid={account ? 'day-end-account-findings' : 'day-end-findings'}
    >
      <h2 className={ui.sectionTitle}>
        {i18n.t(account ? 'dayEnd.accountFindingsTitle' : 'dayEnd.findingsTitle')}
      </h2>
      {account && <p className={ui.muted}>{i18n.t('dayEnd.accountFindingsHint')}</p>}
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
        <p className={ui.muted}>
          {i18n.t(account ? 'dayEnd.accountFindingsEmpty' : 'dayEnd.findingsEmpty')}
        </p>
      ) : (
        <>
          <ul className={styles.itemList}>
            {list.items.map((f) => (
              <li
                key={f.id}
                className={styles.itemTop}
                data-testid={`${prefix}-row-${f.id}`}
                data-finding-kind={f.kind}
                data-finding-closed={findingClosed(f) ? 'true' : 'false'}
              >
                <div>
                  <span className={`${ui.badge} ${ui.badgeWarn}`}>
                    {i18n.t(findingKindLabelKey(f.kind))}
                  </span>
                  {f.businessDay && <span className={ui.muted}> · {f.businessDay}</span>}
                  {f.providerRef && <span className={ui.muted}> · {f.providerRef}</span>}
                  {findingClosed(f) && (
                    <>
                      {' '}
                      <span
                        className={`${ui.badge} ${ui.badgeOk}`}
                        data-testid={`${prefix}-closed-${f.id}`}
                      >
                        {i18n.t('finding.closed')}
                      </span>
                    </>
                  )}
                </div>
                <span className={ui.inlineActions}>
                  <span className={ui.muted}>{i18n.dateTime(f.createdAt)}</span>
                  {canResolve && findingNeedsResolution(f) && f.paymentId && (
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      disabled={actions.busy || opening !== null}
                      onClick={() => void openResolve(f.paymentId ?? '', f.refundId)}
                      data-testid={`${prefix}-resolve-btn-${f.id}`}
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
                data-testid={`${prefix}s-load-more`}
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
