import { NextResponse, type NextRequest } from 'next/server';
import { apiOrigin, apiRequestHeaders } from './api-upstream';
import { POINT_HEADER } from './point-header';

export { apiRequestHeaders } from './api-upstream';

const API_PREFIX = '/api/v1/';

const GUEST_PAGE = /^\/q\/([^/]+)$/;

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

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith(API_PREFIX)) {
    const target = new URL('/v1/' + pathname.slice(API_PREFIX.length) + search, apiOrigin());
    return NextResponse.rewrite(target, {
      request: { headers: apiRequestHeaders(request.headers) },
    });
  }
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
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
