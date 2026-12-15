'use client';

import { useState } from 'react';
import { useI18n } from '../../i18n/context';
import { paymentStateLabelKey, refundBlockedLabelKey } from '../../lib/payment-helpers';
import type { AdminPaymentDetailDto, AdminRefundDto } from '../../lib/payment-types';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';
import { PaymentDetailLists } from './PaymentDetailLists';
import { RefundDialog } from './RefundDialog';
import { ResolveRefundDialog } from './ResolveRefundDialog';

/**
 * One payment as the API reports it. The refund bound, its parts, why a refund is blocked and
 * the payment's findings all come from the detail answer; nothing is recomputed here.
 */
export function PaymentDetailPanel({
  payment,
  pointLabel,
  canRefund,
  busy,
  onRequestRefund,
  onResolveRefund,
}: {
  readonly payment: AdminPaymentDetailDto;
  readonly pointLabel: string;
  readonly canRefund: boolean;
  readonly busy: boolean;
  readonly onRequestRefund: (amountMinor: number, reason: string) => Promise<boolean>;
  readonly onResolveRefund: (
    refund: AdminRefundDto,
    outcome: 'SUCCEEDED' | 'FAILED',
    reason: string,
  ) => Promise<boolean>;
}) {
  const { i18n } = useI18n();
  const [refundOpen, setRefundOpen] = useState(false);
  const [resolving, setResolving] = useState<AdminRefundDto | null>(null);
  const { refundableMinor, refundBlocked } = payment;
  const showRefundBtn = canRefund && refundBlocked === null && refundableMinor > 0;

  return (
    <section
      className={`${ui.card} ${ui.stack}`}
      data-testid="payment-detail"
      data-payment-id={payment.id}
    >
      <div className={styles.ticketHeader}>
        <div>
          <h2 className={ui.sectionTitleData}>
            {payment.orderCode} ·{' '}
            <span className={ui.badge} data-testid="payment-detail-state">
              {i18n.t(paymentStateLabelKey(payment.state))}
            </span>
            {payment.inProgress && (
              <>
                {' '}
                <span
                  className={`${ui.badge} ${ui.badgeWarn}`}
                  data-testid="payment-detail-in-progress"
                >
                  {i18n.t('payments.inProgress')}
                </span>
              </>
            )}
          </h2>
          <div className={ui.muted} data-testid="payment-detail-point">
            {pointLabel} · {i18n.t(`payments.scope.${payment.scope}`)} ·{' '}
            {i18n.dateTime(payment.createdAt)}
          </div>
        </div>
        {showRefundBtn && (
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={busy}
            onClick={() => setRefundOpen(true)}
            data-testid="open-refund-btn"
          >
            {i18n.t('payments.refundBtn')}
          </button>
        )}
      </div>
      {canRefund && refundBlocked !== null && refundBlocked !== 'NOT_CAPTURED' && (
        <p className={ui.muted} data-testid="refund-blocked">
          {i18n.t(refundBlockedLabelKey(refundBlocked))}
        </p>
      )}

      {refundOpen && showRefundBtn && (
        <RefundDialog
          pointLabel={pointLabel}
          maxMinor={refundableMinor}
          parts={payment.refundParts}
          currency={payment.capturedCurrency ?? payment.currency}
          pending={busy}
          onSubmit={(amountMinor, reason) => {
            void onRequestRefund(amountMinor, reason).then((done) => {
              if (done) setRefundOpen(false);
            });
          }}
          onCancel={() => setRefundOpen(false)}
        />
      )}

      {resolving && (
        <ResolveRefundDialog
          target={i18n.t('payments.resolveTarget', {
            amount: i18n.money(resolving.amountMinor, resolving.currency),
            created: i18n.dateTime(resolving.createdAt),
          })}
          pending={busy}
          onSubmit={(outcome, reason) => {
            void onResolveRefund(resolving, outcome, reason).then((done) => {
              if (done) setResolving(null);
            });
          }}
          onCancel={() => setResolving(null)}
        />
      )}

      <div className={styles.summaryGrid}>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('payments.field.requested')}</div>
          <strong data-testid="payment-detail-requested">
            {i18n.money(payment.amountMinor, payment.currency)}
          </strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('payments.field.captured')}</div>
          <strong data-testid="payment-detail-captured">
            {payment.capturedMinor !== null
              ? i18n.money(payment.capturedMinor, payment.capturedCurrency ?? payment.currency)
              : '—'}
          </strong>
        </div>
        <div className={styles.summaryCell}>
          <div className={ui.muted}>{i18n.t('payments.field.refunded')}</div>
          <strong data-testid="payment-detail-refunded">
            {i18n.money(payment.refundedMinor, payment.capturedCurrency ?? payment.currency)}
          </strong>
        </div>
      </div>

      <div className={ui.inlineActions}>
        <span className={ui.muted}>
          {i18n.t('payments.field.businessDay')}: {payment.businessDay}
        </span>
        {payment.unallocatedMinor > 0 && (
          <span className={`${ui.badgeData} ${ui.badgeWarn}`}>
            {i18n.t('payments.field.unallocated')}:{' '}
            {i18n.money(payment.unallocatedMinor, payment.capturedCurrency ?? payment.currency)}
          </span>
        )}
        {payment.refundingMinor > 0 && (
          <span className={`${ui.badgeData} ${ui.badgeWarn}`}>
            {i18n.t('payments.field.refunding')}:{' '}
            {i18n.money(payment.refundingMinor, payment.capturedCurrency ?? payment.currency)}
          </span>
        )}
        {payment.prepaid && <span className={ui.badge}>{i18n.t('payments.flag.prepaid')}</span>}
        {payment.late && (
          <span className={`${ui.badge} ${ui.badgeWarn}`}>{i18n.t('payments.flag.late')}</span>
        )}
        {payment.afterClose && (
          <span className={`${ui.badge} ${ui.badgeWarn}`}>
            {i18n.t('payments.flag.afterClose')}
          </span>
        )}
      </div>

      <PaymentDetailLists
        payment={payment}
        canResolve={canRefund}
        busy={busy}
        onResolve={setResolving}
      />
    </section>
  );
}
