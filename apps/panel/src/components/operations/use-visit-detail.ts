'use client';

import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/client';
import { LatestLoader } from '../../lib/latest-loader';
import type { VisitDetailDto } from '../../lib/ops-types';

export interface VisitDetailState {
  /** The detail of `selectedId` only; another visit's answer is never returned. */
  readonly detail: VisitDetailDto | null;
  readonly loading: boolean;
  readonly error: unknown;
  readonly reload: () => Promise<void>;
}

/**
 * The open check's detail, following the selection and reloading on every live change (`seq`).
 * Requests are aborted and sequenced (LatestLoader), so a slow answer for a visit that is no
 * longer selected is dropped.
 */
export function useVisitDetail(selectedId: string | null, seq: number | undefined) {
  const [detail, setDetail] = useState<VisitDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const loaderRef = useRef<LatestLoader<VisitDetailDto> | null>(null);

  useEffect(() => {
    const loader = new LatestLoader<VisitDetailDto>({
      fetch: async (id, signal) =>
        (await apiRequest<VisitDetailDto>(`/visits/${encodeURIComponent(id)}`, { signal })).data,
      idOf: (d) => d.visit.id,
      onData: (_id, data) => {
        setDetail(data);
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

  const shown = detail !== null && detail.visit.id === selectedId ? detail : null;
  const state: VisitDetailState = {
    detail: shown,
    loading,
    error,
    reload: () => loaderRef.current?.reload() ?? Promise.resolve(),
  };
  return state;
}
