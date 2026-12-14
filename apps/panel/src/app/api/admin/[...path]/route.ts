import { NextResponse, type NextRequest } from 'next/server';
import {
  MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES,
  SAFE_METHODS,
  UPSTREAM_TIMEOUT_MS,
  apiOrigin,
  buildAdminProxyHeaders,
  readCappedBytes,
} from '../../../../api-upstream';

const API_PREFIX = '/api/admin/';
const FORWARDED_RESPONSE = ['content-type', 'etag', 'retry-after', 'x-request-id'] as const;

function jsonError(status: number, message: string): NextResponse {
  return NextResponse.json(
    { statusCode: status, message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Rejects path traversal or backslashes before forwarding to the API. */
function extractSubpath(pathname: string): string | null {
  if (!pathname.startsWith(API_PREFIX)) return null;
  const rest = pathname.slice(API_PREFIX.length);
  if (!rest || rest.includes('\\')) return null;
  const segments = rest.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.')) return null;
  return rest;
}

async function handle(request: NextRequest): Promise<NextResponse> {
  const method = request.method.toUpperCase();
  const subpath = extractSubpath(request.nextUrl.pathname);
  if (subpath === null) return jsonError(404, 'NOT_FOUND');

  const headerResult = buildAdminProxyHeaders(request.headers, method);
  if (!headerResult.ok) return jsonError(403, headerResult.reason);

  let body: Uint8Array | undefined;
  if (!SAFE_METHODS.has(method)) {
    const declared = request.headers.get('content-length');
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_REQUEST_BYTES) {
      return jsonError(413, 'PAYLOAD_TOO_LARGE');
    }
    const bytes = await readCappedBytes(request.body, MAX_REQUEST_BYTES);
    if (bytes === null) return jsonError(413, 'PAYLOAD_TOO_LARGE');
    if (bytes.byteLength > 0) body = bytes;
  }

  const target = new URL('/v1/admin/' + subpath + request.nextUrl.search, apiOrigin());
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers: headerResult.headers,
      ...(body !== undefined ? { body: new Uint8Array(body) } : {}),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return jsonError(502, 'UPSTREAM_UNAVAILABLE');
  }

  // Never follow redirects or leak redirect targets from the upstream API.
  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonError(502, 'UPSTREAM_REDIRECT');
  }

  const responseBytes =
    method === 'HEAD' || upstream.status === 204
      ? new Uint8Array(0)
      : await readCappedBytes(upstream.body, MAX_RESPONSE_BYTES);
  if (responseBytes === null) return jsonError(502, 'RESPONSE_TOO_LARGE');

  const responseHeaders = new Headers({ 'Cache-Control': 'no-store' });
  for (const name of FORWARDED_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  for (const cookie of upstream.headers.getSetCookie()) {
    responseHeaders.append('set-cookie', cookie);
  }

  return new NextResponse(
    upstream.status === 204 || method === 'HEAD' ? null : new Uint8Array(responseBytes),
    { status: upstream.status, headers: responseHeaders },
  );
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
