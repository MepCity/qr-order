import { AdminApiError, parseApiErrorBody } from './errors';
import { formatIfMatch, parseEtag } from './etag';

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  readonly ifMatch?: number;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  /** True for login/anonymous calls where 401 should NOT trigger global sign-in redirect. */
  readonly anonymous?: boolean;
}

export interface ApiResult<T> {
  readonly data: T;
  readonly etag: number | null;
}

let unauthorizedHandler: (() => void) | null = null;

/** Registers a global 401 handler (set by the authenticated shell to return to sign-in). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/**
 * Browser client for same-origin /api/admin/* calls. Attaches X-QR-Panel: 1 on mutations,
 * If-Match when supplied, and Idempotency-Key on creates. Never reads or exposes cookies.
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResult<T>> {
  const method = options.method ?? 'GET';
  const headers = new Headers({ accept: 'application/json' });
  if (method !== 'GET') {
    headers.set('x-qr-panel', '1');
  }
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  if (options.ifMatch !== undefined) {
    headers.set('if-match', formatIfMatch(options.ifMatch));
  }
  if (options.idempotencyKey) {
    headers.set('idempotency-key', options.idempotencyKey);
  }

  let response: Response;
  try {
    response = await fetch('/api/admin' + path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new AdminApiError(0, 'NETWORK');
  }

  if (response.status === 204) {
    return { data: undefined as T, etag: parseEtag(response.headers.get('etag')) };
  }

  let parsed: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const apiError = parseApiErrorBody(
      response.status,
      parsed,
      response.headers.get('retry-after'),
    );
    if (response.status === 401 && !options.anonymous) {
      unauthorizedHandler?.();
    }
    throw apiError;
  }

  return {
    data: parsed as T,
    etag: parseEtag(response.headers.get('etag')),
  };
}
