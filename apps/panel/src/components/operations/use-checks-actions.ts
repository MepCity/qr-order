'use client';

import type { SettlementMethod } from '@qr/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import { IdempotencyKeyTracker } from '../../lib/idempotency';
import type { RoundDetailDto, VisitDetailDto } from '../../lib/ops-types';
import { useOpsAction } from './use-ops-action';

export interface PendingForceSettle {
  readonly round: RoundDetailDto;
  readonly method: SettlementMethod;
  readonly reference: string | null;
}

export function useChecksActions(opts: {
  readonly selectedId: string | null;
  readonly detail: VisitDetailDto | null;
  readonly reloadVisits: () => Promise<void>;
  readonly reloadDetail: () => Promise<void>;
  readonly onVisitClosed: (id: string) => void;
}) {
  const { selectedId, detail, reloadVisits, reloadDetail, onVisitClosed } = opts;
  const action = useOpsAction(reloadVisits);
  const [pendingForce, setPendingForce] = useState<PendingForceSettle | null>(null);
  const refundKeysRef = useRef(new IdempotencyKeyTracker());

  useEffect(() => {
    setPendingForce(null);
  }, [selectedId]);

  const closeVisit = useCallback(
    (reason: string | null, force: boolean) => {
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
          onVisitClosed(id);
          return Promise.resolve();
        },
      );
    },
    [detail, selectedId, action, onVisitClosed],
  );

  const cancelRound = useCallback(
    (r: RoundDetailDto, reason: string) =>
      void action.run(
        r.id,
        () =>
          apiRequest(`/rounds/${r.id}/cancel`, {
            method: 'POST',
            ifMatch: r.version,
            body: { reason },
          }),
        reloadDetail,
      ),
    [action, reloadDetail],
  );

  const settleRound = useCallback(
    (r: RoundDetailDto, method: SettlementMethod, reference: string | null, force = false) =>
      void action.run(
        r.id,
        async () => {
          try {
            await apiRequest(`/rounds/${r.id}/settlement`, {
              method: 'POST',
              ifMatch: r.version,
              body: {
                method,
                amountMinor: r.payableMinor,
                reference,
                ...(force ? { force: true } : {}),
              },
            });
            setPendingForce(null);
          } catch (err) {
            if (!force && err instanceof AdminApiError && err.code === 'PAYMENT_IN_PROGRESS') {
              setPendingForce({ round: r, method, reference });
              return;
            }
            throw err;
          }
        },
        reloadDetail,
      ),
    [action, reloadDetail],
  );

  const manualRefundRound = useCallback(
    (
      r: RoundDetailDto,
      method: SettlementMethod,
      amountMinor: number,
      reason: string,
      reference: string | null,
    ) =>
      void action.run(
        `manual-refund:${r.id}`,
        async () => {
          const body = { method, amountMinor, reason, reference };
          const key = refundKeysRef.current.keyFor(`/rounds/${r.id}/manual-refund`, body);
          try {
            await apiRequest(`/rounds/${r.id}/manual-refund`, {
              method: 'POST',
              ifMatch: r.version,
              idempotencyKey: key,
              body,
            });
            refundKeysRef.current.succeeded();
          } catch (err) {
            refundKeysRef.current.failed(err);
            throw err;
          }
        },
        reloadDetail,
      ),
    [action, reloadDetail],
  );

  return {
    busy: action.busyId !== null,
    actionError: action.actionError,
    notice: action.notice,
    pendingForce,
    clearPendingForce: () => setPendingForce(null),
    confirmForceSettle: () => {
      if (pendingForce) {
        settleRound(pendingForce.round, pendingForce.method, pendingForce.reference, true);
      }
    },
    closeVisit,
    cancelRound,
    settleRound,
    manualRefundRound,
  };
}
