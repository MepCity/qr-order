import { apiRequest } from './client';
import type { PageDto } from './types';

export const DEFAULT_LIST_LIMIT = 100;
const MAX_FETCH_ALL_PAGES = 50;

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

/**
 * Fetches every cursor page of a reference collection (e.g. branches or groups for dropdowns)
 * so selector lists never silently truncate at 100 items.
 */
export async function fetchAllPages<T>(
  path: string,
  params: Readonly<Record<string, string | number | undefined>> = {},
  signal?: AbortSignal,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_FETCH_ALL_PAGES; page++) {
    const url = buildListUrl(path, { ...params, limit: 100, cursor });
    const { data } = await apiRequest<PageDto<T>>(url, signal ? { signal } : {});
    all.push(...data.items);
    if (!data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return all;
}
