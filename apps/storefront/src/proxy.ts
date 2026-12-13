import { NextResponse, type NextRequest } from 'next/server';
import { proxyTrust } from './proxy-config.mjs';

const API_PREFIX = '/api/v1/';

// next.config rewrites are frozen into the build output. Resolving the API origin here, at
// request time, lets the same build run against whatever QR_API_ORIGIN it is started with.
function apiOrigin() {
  return new URL(process.env.QR_API_ORIGIN || 'http://127.0.0.1:3180').origin;
}

/** One address as the edge wrote it; the API parses it strictly (client-address.ts). */
const SINGLE_ADDRESS = /^[0-9A-Fa-f:.]{2,45}$/;

/**
 * Headers the API trusts from this proxy alone (apps/api/src/rate-limit/client-address.ts). Any
 * inbound copy is dropped, so a browser can never speak for the proxy. With QR_PROXY_SECRET and
 * QR_CLIENT_ADDRESS_HEADER set (always together, proxy-config.mjs), the secret is sent and the
 * client address is copied from the header that the edge in front of this server sets and
 * overwrites (e.g. a load balancer's client-IP header). Next itself offers no unspoofable client
 * address. A value that is not exactly one address (a list, a repeated header) is not forwarded:
 * nothing says which entry the edge wrote, and the API then limits the request per point.
 */
export function apiRequestHeaders(
  inbound: Headers,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Headers {
  const headers = new Headers();
  inbound.forEach((value, name) => {
    if (!name.toLowerCase().startsWith('x-qr-')) headers.set(name, value);
  });
  const trust = proxyTrust(env);
  if (!trust) return headers;
  headers.set('x-qr-proxy-secret', trust.secret);
  const address = inbound.get(trust.addressHeader)?.trim();
  if (address && SINGLE_ADDRESS.test(address)) headers.set('x-qr-client-address', address);
  return headers;
}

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
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
