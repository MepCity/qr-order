'use client';

import { useEffect, useRef, useState } from 'react';
import { fetchAllPages } from '../../lib/pagination';
import type { AdminPaymentDto } from '../../lib/payment-types';
import { RequestGate } from '../../lib/request-gate';

export interface VisitPayments {
  readonly visitId: string | null;
  readonly payments: readonly AdminPaymentDto[];
  readonly error: unknown;
}

const EMPTY: VisitPayments = { visitId: null, payments: [], error: undefined };

/**
 * The selected visit's online payments, read with the list's `visitId` filter (all days of the
 * visit) when the signed-in user holds `payments.read`. Each payment carries the server's
 * `inProgress`. Aborts and clears whenever branch or visit changes; a failed read is reported.
 */
export function useVisitPayments(
  branchId: string | null,
  visitId: string | null,
  canReadPayments: boolean,
  seq: number | undefined,
): VisitPayments {
  const [state, setState] = useState<VisitPayments>(EMPTY);
  const gateRef = useRef(new RequestGate());

  useEffect(() => {
    gateRef.current.reset();
    setState(EMPTY);
  }, [branchId, visitId, canReadPayments]);

  useEffect(() => {
    if (!canReadPayments || !branchId || !visitId) return;
    const gate = gateRef.current;
    const ticket = gate.start();
    void gate
      .run(ticket, (signal) =>
        fetchAllPages<AdminPaymentDto>(
          `/branches/${encodeURIComponent(branchId)}/payments`,
          { visitId },
          signal,
        ),
      )
      .then((res) => {
        if (res.status === 'ok') {
          setState({ visitId, payments: res.value.items, error: undefined });
        } else if (res.status === 'error') {
          setState((prev) => ({ ...prev, visitId, error: res.error }));
        }
      });
    return () => gate.reset();
  }, [branchId, visitId, canReadPayments, seq]);

  return state.visitId === visitId ? state : EMPTY;
}
