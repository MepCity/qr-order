'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from './client';
import { DEFAULT_LIST_LIMIT, buildListUrl, mergePageItems } from './pagination';
import type { PageDto } from './types';

export interface PaginatedListState<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: unknown;
  readonly reload: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
}

/**
 * Manages a cursor-paginated list backed by a `PageDto<T>` endpoint.
 * Resets on query changes, cancels stale in-flight requests, and appends pages without replacing
 * already-mounted rows so scroll position and focus remain intact.
 */
export function usePaginatedList<T>(
  path: string,
  params: Readonly<Record<string, string | number | undefined>>,
  keyOf: (item: T) => string,
  options: { readonly enabled?: boolean; readonly limit?: number } = {},
): PaginatedListState<T> {
  const enabled = options.enabled ?? true;
  const limit = options.limit ?? DEFAULT_LIST_LIMIT;
  const paramsKey = JSON.stringify(params);

  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;
  const abortRef = useRef<AbortController | null>(null);
  const nextCursorRef = useRef<string | null>(null);
  nextCursorRef.current = nextCursor;

  const reload = useCallback(async () => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(undefined);
    const parsedParams = JSON.parse(paramsKey) as Record<string, string | number | undefined>;
    try {
      const url = buildListUrl(path, { ...parsedParams, limit });
      const { data } = await apiRequest<PageDto<T>>(url, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setItems([...data.items]);
      setNextCursor(data.nextCursor);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [enabled, path, paramsKey, limit]);

  useEffect(() => {
    void reload();
    return () => {
      abortRef.current?.abort();
    };
  }, [reload]);

  const loadMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!enabled || !cursor || loadingMore) return;
    setLoadingMore(true);
    setError(undefined);
    const parsedParams = JSON.parse(paramsKey) as Record<string, string | number | undefined>;
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    try {
      const url = buildListUrl(path, { ...parsedParams, limit, cursor });
      const { data } = await apiRequest<PageDto<T>>(url);
      setItems((prev) => mergePageItems(prev, data.items, keyOfRef.current));
      setNextCursor(data.nextCursor);
      if (typeof window !== 'undefined') {
        requestAnimationFrame(() => {
          if (Math.abs(window.scrollY - scrollY) > 4) window.scrollTo(window.scrollX, scrollY);
        });
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoadingMore(false);
    }
  }, [enabled, path, paramsKey, limit, loadingMore]);

  return { items, nextCursor, loading, loadingMore, error, reload, loadMore };
}
