import { NextResponse, type NextRequest } from 'next/server';
import {
  MAX_RESPONSE_BYTES,
  UPSTREAM_TIMEOUT_MS,
  apiOrigin,
  buildAdminProxyHeaders,
  readCappedBytes,
} from '../../../../../../api-upstream';

/** Heartbeat is 20 s; idle timeout is safely above two missed heartbeats. */
export const STREAM_IDLE_TIMEOUT_MS = 45_000;
export const STREAM_CONNECT_TIMEOUT_MS = UPSTREAM_TIMEOUT_MS;

const STREAM_PATH = /^\/api\/admin\/branches\/([A-Za-z0-9._~-]+)\/stream$/;
const FORWARDED_ERROR_HEADERS = ['content-type', 'retry-after', 'x-request-id'] as const;

export interface StreamProxyOptions {
  readonly connectTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

function jsonError(status: number, message: string): NextResponse {
  return NextResponse.json(
    { statusCode: status, message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Validates the raw request pathname and returns the branch id segment, or null. */
export function extractStreamBranchId(pathname: string): string | null {
  const match = STREAM_PATH.exec(pathname);
  const id = match?.[1];
  if (!id || /^\.+$/.test(id)) return null;
  return id;
}

/**
 * Streaming SSE pass-through for `/api/admin/branches/:id/stream`.
 * Applies the same inbound header allow-list, Origin/X-QR-Panel stamping and trusted proxy
 * client-address forwarding as `[...path]/route.ts`, forwards `Last-Event-ID`, imposes no
 * response size cap or buffering on 200 streams, propagates disconnect both ways and bounds
 * silent upstream stalls with an idle timeout longer than the 20 s heartbeat.
 */
export async function proxyAdminStream(
  request: NextRequest,
  options: StreamProxyOptions = {},
): Promise<Response> {
  const branchId = extractStreamBranchId(request.nextUrl.pathname);
  if (branchId === null) return jsonError(404, 'NOT_FOUND');

  const headerResult = buildAdminProxyHeaders(request.headers, 'GET');
  if (!headerResult.ok) return jsonError(403, headerResult.reason);

  const lastEventId = request.headers.get('last-event-id');
  if (lastEventId !== null) headerResult.headers.set('last-event-id', lastEventId);

  const target = new URL(
    `/v1/admin/branches/${branchId}/stream${request.nextUrl.search}`,
    apiOrigin(),
  );
  const connectTimeoutMs = options.connectTimeoutMs ?? STREAM_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;

  const upstreamAbort = new AbortController();
  const onClientAbort = () => upstreamAbort.abort();
  if (request.signal.aborted) {
    upstreamAbort.abort();
  } else {
    request.signal.addEventListener('abort', onClientAbort, { once: true });
  }

  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    upstreamAbort.abort();
  }, connectTimeoutMs);
  const clearConnectTimer = () => {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: 'GET',
      headers: headerResult.headers,
      cache: 'no-store',
      redirect: 'manual',
      signal: upstreamAbort.signal,
    });
  } catch {
    clearConnectTimer();
    request.signal.removeEventListener('abort', onClientAbort);
    return jsonError(502, 'UPSTREAM_UNAVAILABLE');
  }
  clearConnectTimer();

  if (upstream.status >= 300 && upstream.status < 400) {
    request.signal.removeEventListener('abort', onClientAbort);
    await upstream.body?.cancel().catch(() => {});
    return jsonError(502, 'UPSTREAM_REDIRECT');
  }

  if (upstream.status !== 200) {
    request.signal.removeEventListener('abort', onClientAbort);
    const bytes = await readCappedBytes(upstream.body, MAX_RESPONSE_BYTES);
    if (bytes === null) return jsonError(502, 'RESPONSE_TOO_LARGE');
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    for (const name of FORWARDED_ERROR_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) headers.append('set-cookie', cookie);
    return new NextResponse(new Uint8Array(bytes), { status: upstream.status, headers });
  }

  if (!upstream.body) {
    request.signal.removeEventListener('abort', onClientAbort);
    return jsonError(502, 'UPSTREAM_UNAVAILABLE');
  }

  const reader = upstream.body.getReader();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let done = false;

  const cleanup = (abortUpstream: boolean) => {
    if (done) return;
    done = true;
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    request.signal.removeEventListener('abort', onClientAbort);
    if (abortUpstream) {
      upstreamAbort.abort();
      void reader.cancel().catch(() => {});
    }
  };

  const resetIdle = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      cleanup(true);
      try {
        controller.close();
      } catch {}
    }, idleTimeoutMs);
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      resetIdle(controller);
    },
    async pull(controller) {
      if (done) return;
      try {
        const result = await reader.read();
        if (done) return;
        if (result.done) {
          cleanup(false);
          try {
            controller.close();
          } catch {}
          return;
        }
        resetIdle(controller);
        controller.enqueue(result.value);
      } catch {
        cleanup(true);
        try {
          controller.close();
        } catch {}
      }
    },
    cancel() {
      cleanup(true);
    },
  });

  const responseHeaders = new Headers({
    'Content-Type': upstream.headers.get('content-type') ?? 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const requestId = upstream.headers.get('x-request-id');
  if (requestId !== null) responseHeaders.set('x-request-id', requestId);
  for (const cookie of upstream.headers.getSetCookie())
    responseHeaders.append('set-cookie', cookie);

  return new Response(stream, { status: 200, headers: responseHeaders });
}
