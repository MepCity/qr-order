'use client';

import { useCallback, useRef, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { useActionLock } from '../../lib/action-lock';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import { IdempotencyKeyTracker } from '../../lib/idempotency';
import type { AdminPaymentDetailDto, AdminRefundDto } from '../../lib/payment-types';

/**
 * Refund and resolve actions of the payments screens. Each resolves to true when its dialog can
 * close (done, or the record changed elsewhere and was reloaded) and false when it failed and the
 * error is shown, so the dialog stays open with what the user typed.
 */
export function usePaymentsActions(
  getPayment: () => AdminPaymentDetailDto | null | undefined,
  reloadAll: () => Promise<void>,
) {
  const { i18n } = useI18n();
  const lock = useActionLock();
  const refundKeysRef = useRef(new IdempotencyKeyTracker());
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const requestRefund = useCallback(
    async (amountMinor: number, reason: string): Promise<boolean> => {
      let done = false;
      await lock.run('refund', async () => {
        const target = getPayment();
        if (!target) return;
        setActionError(undefined);
        setNotice(null);
        setSuccess(null);
        const body = { amountMinor, reason };
        const key = refundKeysRef.current.keyFor(`/payments/${target.id}/refunds`, body);
        try {
          await apiRequest<AdminRefundDto>(`/payments/${encodeURIComponent(target.id)}/refunds`, {
            method: 'POST',
            ifMatch: target.version,
            idempotencyKey: key,
            body,
          });
          refundKeysRef.current.succeeded();
          done = true;
          setSuccess(i18n.t('payments.refundSuccess'));
          await reloadAll();
        } catch (err) {
          refundKeysRef.current.failed(err);
          if (err instanceof AdminApiError && err.status === 412) {
            done = true;
            setNotice(i18n.t('ops.updatedElsewhere'));
            await reloadAll();
          } else {
            setActionError(err);
          }
        }
      });
      return done;
    },
    [lock, getPayment, reloadAll, i18n],
  );

  const resolveRefund = useCallback(
    async (
      refund: AdminRefundDto,
      outcome: 'SUCCEEDED' | 'FAILED',
      reason: string,
    ): Promise<boolean> => {
      let done = false;
      await lock.run(`resolve:${refund.id}`, async () => {
        setActionError(undefined);
        setNotice(null);
        setSuccess(null);
        try {
          await apiRequest<AdminRefundDto>(`/refunds/${encodeURIComponent(refund.id)}/resolve`, {
            method: 'POST',
            ifMatch: refund.version,
            body: { outcome, reason },
          });
          done = true;
          setSuccess(i18n.t('payments.resolveSuccess'));
          await reloadAll();
        } catch (err) {
          if (err instanceof AdminApiError && err.status === 412) {
            done = true;
            setNotice(i18n.t('ops.updatedElsewhere'));
            await reloadAll();
          } else {
            setActionError(err);
          }
        }
      });
      return done;
    },
    [lock, reloadAll, i18n],
  );

  return {
    busy: lock.busyId !== null,
    actionError,
    notice,
    success,
    setActionError,
    setNotice,
    requestRefund,
    resolveRefund,
  };
}
