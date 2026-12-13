import { proxyTrust } from './proxy-config.mjs';

/*
 * How this web server speaks to the API on a guest's behalf, in both of its roles: forwarding the
 * browser's /api/v1 requests (src/proxy.ts) and fetching the menu for the server-rendered page
 * (src/server/menu.ts). Both establish trust with exactly these functions (docs/kararlar.md 09).
 */

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The API origin, resolved at request time: next.config rewrites are frozen into the build
 * output, and the same build must run against whatever QR_API_ORIGIN it is started with.
 */
export function apiOrigin(env: Env = process.env): string {
  return new URL(env.QR_API_ORIGIN || 'http://127.0.0.1:3180').origin;
}

/** One address as the edge wrote it; the API parses it strictly (client-address.ts). */
const SINGLE_ADDRESS = /^[0-9A-Fa-f:.]{2,45}$/;

/**
 * Adds the headers the API trusts from this server alone (apps/api/src/rate-limit/
 * client-address.ts) to `headers`, which must not carry any x-qr-* header of the browser's. With
 * QR_PROXY_SECRET and QR_CLIENT_ADDRESS_HEADER set (always together, proxy-config.mjs), the
 * secret is sent and the client address is copied from the header that the edge in front of this
 * server sets and overwrites (e.g. a load balancer's client-IP header). Next itself offers no
 * unspoofable client address. A value that is not exactly one address (a list, a repeated header)
 * is not forwarded: nothing says which entry the edge wrote, and the API then limits the request
 * per point.
 */
export function addProxyTrust(headers: Headers, inbound: Headers, env: Env = process.env): Headers {
  const trust = proxyTrust(env);
  if (!trust) return headers;
  headers.set('x-qr-proxy-secret', trust.secret);
  const address = inbound.get(trust.addressHeader)?.trim();
  if (address && SINGLE_ADDRESS.test(address)) headers.set('x-qr-client-address', address);
  return headers;
}

/**
 * The headers of a browser request forwarded to the API: everything but x-qr-* (so a browser can
 * never speak for the proxy), plus this server's own trust headers.
 */
export function apiRequestHeaders(inbound: Headers, env: Env = process.env): Headers {
  const headers = new Headers();
  inbound.forEach((value, name) => {
    if (!name.toLowerCase().startsWith('x-qr-')) headers.set(name, value);
  });
  return addProxyTrust(headers, inbound, env);
}
