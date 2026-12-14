import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { panelOrigins, proxyTrust } from './proxy-config.mjs';

type Env = Readonly<Record<string, string | undefined>>;

export const UPSTREAM_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_REQUEST_BYTES = ORDER_BODY_LIMIT_BYTES;
export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/*
 * Origins are resolved at request time so one build runs against any configuration, and validated
 * by proxy-config.mjs (loopback defaults in local mode only; next.config.mjs checks them at start).
 */

/** API origin the admin proxy and server-side session lookups call. */
export function apiOrigin(env: Env = process.env): string {
  return panelOrigins(env).api;
}

/** Configured panel origin used for CSRF validation and forwarded Origin to the admin API. */
export function panelOrigin(env: Env = process.env): string {
  return panelOrigins(env).panel;
}

/** Guest storefront origin used to build printable QR links for service points. */
export function storefrontOrigin(env: Env = process.env): string {
  return panelOrigins(env).storefront;
}

/** One address as the edge wrote it; the API parses it strictly. */
const SINGLE_ADDRESS = /^[0-9A-Fa-f:.]{2,45}$/;

/**
 * Adds the trusted-proxy headers (X-QR-Proxy-Secret and X-QR-Client-Address) from the edge
 * header configured in QR_CLIENT_ADDRESS_HEADER, never trusting browser-supplied x-qr-* headers.
 */
export function addProxyTrust(headers: Headers, inbound: Headers, env: Env = process.env): Headers {
  const trust = proxyTrust(env);
  if (!trust) return headers;
  headers.set('x-qr-proxy-secret', trust.secret);
  const address = inbound.get(trust.addressHeader)?.trim();
  if (address && SINGLE_ADDRESS.test(address)) headers.set('x-qr-client-address', address);
  return headers;
}

const FORWARDED_INBOUND = [
  'accept',
  'accept-language',
  'content-type',
  'cookie',
  'if-match',
  'idempotency-key',
] as const;

export type ProxyHeaderResult =
  | { readonly ok: true; readonly headers: Headers }
  | { readonly ok: false; readonly reason: 'ORIGIN_REFUSED' };

/**
 * Validates inbound browser CSRF headers for state-changing requests and builds the sanitized
 * header set sent to /v1/admin/* on the API.
 */
export function buildAdminProxyHeaders(
  inbound: Headers,
  method: string,
  env: Env = process.env,
): ProxyHeaderResult {
  const configuredOrigin = panelOrigin(env);
  if (!SAFE_METHODS.has(method.toUpperCase())) {
    const reqOrigin = inbound.get('origin');
    const reqPanel = inbound.get('x-qr-panel');
    if (reqOrigin !== configuredOrigin || reqPanel !== '1') {
      return { ok: false, reason: 'ORIGIN_REFUSED' };
    }
  }
  const headers = new Headers();
  for (const name of FORWARDED_INBOUND) {
    const value = inbound.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('origin', configuredOrigin);
  headers.set('x-qr-panel', '1');
  // The request id is this server's, never the browser's: the API logs it and echoes it back.
  headers.set('x-request-id', crypto.randomUUID());
  return { ok: true, headers: addProxyTrust(headers, inbound, env) };
}

/** Reads a stream up to `limit` bytes; returns null if the stream exceeds `limit`. */
export async function readCappedBytes(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
