import { timingSafeEqual, createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { ProxyTrustConfig } from '../config.js';

export const PROXY_SECRET_HEADER = 'x-qr-proxy-secret';
export const CLIENT_ADDRESS_HEADER = 'x-qr-client-address';

/** `::ffff:1.2.3.4` is an IPv4 client on a dual-stack socket. */
function canonical(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped?.[1] ?? address.toLowerCase();
}

/**
 * The rate-limit key of an address. One IPv6 subscriber usually holds a whole /64, so IPv6
 * addresses are keyed by their first four groups; otherwise a client could rotate addresses.
 */
export function addressKey(address: string): string {
  const value = canonical(address);
  if (isIP(value) !== 6) return value;
  const [head = '', tail = ''] = value.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = value.includes('::')
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return (
    groups
      .slice(0, 4)
      .map((group) => group.replace(/^0+(?=.)/, ''))
      .join(':') + '::/64'
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest();

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * The client address used for rate limiting, or null when it is unknown: a trusted proxy that
 * does not know the client's address (it has no trustworthy source for it) is not limited per
 * address; the per-point limit still applies. Forwarding headers from anyone else are ignored.
 */
export function clientAddress(req: IncomingMessage, trust: ProxyTrustConfig): string | null {
  const socket = canonical(req.socket.remoteAddress ?? '');
  const presented = headerValue(req, PROXY_SECRET_HEADER);
  const trusted =
    trust.secret !== null &&
    presented !== undefined &&
    timingSafeEqual(digest(presented), digest(trust.secret)) &&
    (trust.addresses.length === 0 || trust.addresses.map(canonical).includes(socket));
  if (!trusted) return socket || null;
  const forwarded = headerValue(req, CLIENT_ADDRESS_HEADER)?.trim();
  return forwarded && isIP(canonical(forwarded)) !== 0 ? canonical(forwarded) : null;
}
