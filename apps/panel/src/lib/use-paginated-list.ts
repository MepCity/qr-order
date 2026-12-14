'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from './client';
import { DEFAULT_LIST_LIMIT, buildListUrl, mergePageItems } from './pagination';
import { RequestGate } from './request-gate';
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
 * Resets on query changes, cancels stale in-flight requests (initial pages and "load more" pages
 * alike, via `RequestGate`), and appends pages without replacing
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
  const [gate] = useState(() => new RequestGate());
  const nextCursorRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);

  const reload = useCallback(async () => {
    // Invalidate the previous query (including any pending "load more") before anything else.
    gate.reset();
    nextCursorRef.current = null;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    if (!enabled) {
      setLoading(false);
      return;
    }
    const ticket = gate.start();
    setLoading(true);
    setNextCursor(null);
    setError(undefined);
    const parsedParams = JSON.parse(paramsKey) as Record<string, string | number | undefined>;
    const url = buildListUrl(path, { ...parsedParams, limit });
    const result = await gate.run(ticket, (signal) => apiRequest<PageDto<T>>(url, { signal }));
    if (result.status === 'stale') return;
    if (result.status === 'ok') {
      setItems([...result.value.data.items]);
      nextCursorRef.current = result.value.data.nextCursor;
      setNextCursor(result.value.data.nextCursor);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }, [enabled, path, paramsKey, limit, gate]);

  useEffect(() => {
    void reload();
    return () => gate.reset();
  }, [reload, gate]);

  const loadMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!enabled || !cursor || loadingMoreRef.current) return;
    const ticket = gate.start();
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError(undefined);
    const parsedParams = JSON.parse(paramsKey) as Record<string, string | number | undefined>;
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    const url = buildListUrl(path, { ...parsedParams, limit, cursor });
    const result = await gate.run(ticket, (signal) => apiRequest<PageDto<T>>(url, { signal }));
    // A reload or filter change happened meanwhile: drop the page, the new query owns the list.
    if (result.status === 'stale') return;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    if (result.status === 'error') {
      setError(result.error);
      return;
    }
    const { data } = result.value;
    setItems((prev) => mergePageItems(prev, data.items, keyOfRef.current));
    nextCursorRef.current = data.nextCursor;
    setNextCursor(data.nextCursor);
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        if (Math.abs(window.scrollY - scrollY) > 4) window.scrollTo(window.scrollX, scrollY);
      });
    }
  }, [enabled, path, paramsKey, limit, gate]);

  return { items, nextCursor, loading, loadingMore, error, reload, loadMore };
}
