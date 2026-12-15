import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { NextResponse, type NextRequest } from 'next/server';
import { apiOrigin, apiRequestHeaders } from './api-upstream';
import { POINT_HEADER } from './point-header';

export { apiRequestHeaders } from './api-upstream';

const API_PREFIX = '/api/v1/';

const GUEST_PAGE = /^\/q\/([^/]+)$/;

/** The guest's return page from a provider: /odeme/{return code} (the API's return code form). */
const PAY_RETURN_PAGE = /^\/odeme\/[A-Za-z0-9_-]{43}$/;

function contentSecurityPolicy(nonce: string) {
  const dev = process.env.NODE_ENV === 'development';
  return [
    "default-src 'self'",
    // Next applies this nonce to its own inline and bundle scripts during dynamic rendering.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * How much of a request body Next keeps for this proxy (next.config.mjs). Next forwards a longer
 * body cut short, which the API would refuse as malformed JSON (400) instead of too large (413):
 * so anything over the API's limit is answered 413 here, before it is forwarded. Twice the limit
 * (plus one) keeps a cut body over the limit as long as no single network read is larger than the
 * limit itself (Node reads at most 64 KiB at a time).
 */
export const PROXY_BODY_BUFFER_BYTES = 2 * ORDER_BODY_LIMIT_BYTES + 1;

const tooLarge = () =>
  NextResponse.json({ statusCode: 413, message: 'PAYLOAD_TOO_LARGE' }, { status: 413 });

/** Whether the body of an API request is over the API's own limit (docs/api.md). */
export async function bodyOverLimit(request: Request): Promise<boolean> {
  if (request.method === 'GET' || request.method === 'HEAD' || !request.body) return false;
  const declared = request.headers.get('content-length');
  // Node checks a declared length against the bytes received, so it can be trusted here.
  if (declared !== null && /^\d+$/.test(declared)) return Number(declared) > ORDER_BODY_LIMIT_BYTES;
  // Sent in chunks without a declared length: count what Next buffered.
  return (await request.clone().arrayBuffer()).byteLength > ORDER_BODY_LIMIT_BYTES;
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith(API_PREFIX)) {
    if (await bodyOverLimit(request)) return tooLarge();
    const target = new URL('/v1/' + pathname.slice(API_PREFIX.length) + search, apiOrigin());
    const forwarded = apiRequestHeaders(request.headers);
    if (pathname.startsWith('/api/v1/pay/')) {
      const qrToken = request.headers.get('x-qr-token');
      if (qrToken) forwarded.set('x-qr-token', qrToken);
    }
    return NextResponse.rewrite(target, {
      request: { headers: forwarded },
    });
  }
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  if (request.method === 'POST' && PAY_RETURN_PAGE.test(pathname)) {
    // A hosted payment page (iyzico) sends the guest's browser back with a cross-site form POST
    // (a `token` field). The page is a GET: 303 to the same address, from any origin, without
    // reading or trusting the body; no cookie is read or set and nothing changes. What happened
    // to the payment is the payments service's answer, which the page polls for.
    const response = new NextResponse(null, {
      status: 303,
      headers: { Location: pathname + search, 'Cache-Control': 'no-store' },
    });
    response.headers.set('Content-Security-Policy', policy);
    return response;
  }
  const headers = new Headers(request.headers);
  headers.delete(POINT_HEADER);
  const point = GUEST_PAGE.exec(pathname)?.[1];
  if (point) headers.set(POINT_HEADER, point);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [{ source: '/((?!_next/static|_next/image).*)' }],
};
