import { apiRequest } from './client';
import type { PageDto } from './types';

export const DEFAULT_LIST_LIMIT = 100;
export const MAX_FETCH_ALL_PAGES = 50;

/** Builds a URL with query parameters, omitting undefined or empty values. */
export function buildListUrl(
  path: string,
  params: Readonly<Record<string, string | number | undefined>>,
): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    qs.set(key, String(value));
  }
  const encoded = qs.toString();
  return encoded ? `${path}?${encoded}` : path;
}

/** Appends a page of items onto existing items, deduplicating by key while preserving order. */
export function mergePageItems<T>(
  existing: readonly T[],
  incoming: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const seen = new Set(existing.map(keyOf));
  const out = [...existing];
  for (const item of incoming) {
    const key = keyOf(item);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export interface AllPages<T> {
  readonly items: T[];
  /** True when the page cap was reached and more items exist on the server. */
  readonly truncated: boolean;
}

/**
 * Fetches every cursor page of a reference collection (e.g. branches or groups for dropdowns).
 * Stops after MAX_FETCH_ALL_PAGES pages and reports `truncated` instead of silently cutting the
 * list, so callers can tell the user that a selector is incomplete.
 */
export async function fetchAllPages<T>(
  path: string,
  params: Readonly<Record<string, string | number | undefined>> = {},
  signal?: AbortSignal,
  maxPages: number = MAX_FETCH_ALL_PAGES,
): Promise<AllPages<T>> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const url = buildListUrl(path, { ...params, limit: 100, cursor });
    const { data } = await apiRequest<PageDto<T>>(url, signal ? { signal } : {});
    items.push(...data.items);
    if (!data.nextCursor) return { items, truncated: false };
    cursor = data.nextCursor;
  }
  return { items, truncated: true };
}
