'use client';

import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/client';
import { LatestLoader } from '../../lib/latest-loader';
import type { AdminPaymentDetailDto } from '../../lib/payment-types';

export interface PaymentDetailState {
  readonly data: AdminPaymentDetailDto | null;
  readonly loading: boolean;
  readonly error: unknown;
  readonly reload: () => Promise<void>;
}

/**
 * Loads the selected payment's detail: one request whose answer carries everything the panel
 * shows (point label, refundable amount and its parts, why a refund is blocked, the payment's
 * findings). Requests are aborted/sequenced via LatestLoader; an error is shown, never hidden.
 */
export function usePaymentDetail(selectedId: string | null, seq: number | undefined) {
  const [data, setData] = useState<AdminPaymentDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const loaderRef = useRef<LatestLoader<AdminPaymentDetailDto> | null>(null);

  useEffect(() => {
    const loader = new LatestLoader<AdminPaymentDetailDto>({
      fetch: async (id, signal) =>
        (await apiRequest<AdminPaymentDetailDto>(`/payments/${encodeURIComponent(id)}`, { signal }))
          .data,
      idOf: (d) => d.id,
      onData: (_id, loaded) => {
        setData(loaded);
        setError(undefined);
      },
      onError: (_id, err) => setError(err),
      onLoading: setLoading,
    });
    loaderRef.current = loader;
    return () => {
      loader.dispose();
      if (loaderRef.current === loader) loaderRef.current = null;
    };
  }, []);

  useEffect(() => {
    setError(undefined);
    void loaderRef.current?.select(selectedId);
  }, [selectedId]);

  useEffect(() => {
    if (seq !== undefined && loaderRef.current?.selected) void loaderRef.current.reload();
  }, [seq]);

  const shown = data !== null && data.id === selectedId ? data : null;
  const state: PaymentDetailState = {
    data: shown,
    loading,
    error,
    reload: () => loaderRef.current?.reload() ?? Promise.resolve(),
  };
  return state;
}
