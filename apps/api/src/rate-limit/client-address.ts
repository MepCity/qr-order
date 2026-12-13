import { timingSafeEqual, createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { ProxyTrustConfig } from '../config.js';

export const PROXY_SECRET_HEADER = 'x-qr-proxy-secret';
export const CLIENT_ADDRESS_HEADER = 'x-qr-client-address';

/** The eight 16-bit groups of an IPv6 address (without zone), embedded IPv4 included. */
function ipv6Groups(address: string): number[] {
  const embedded = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  let text = address;
  if (embedded) {
    const [a, b, c, d] = embedded.slice(1).map(Number) as [number, number, number, number];
    text =
      address.slice(0, embedded.index) +
      ((a << 8) | b).toString(16) +
      ':' +
      ((c << 8) | d).toString(16);
  }
  const [head = '', tail = ''] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = text.includes('::')
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return groups.map((group) => parseInt(group, 16));
}

/**
 * One spelling per address, or null if `raw` is not an IP address. IPv4 stays dotted; an
 * IPv4-mapped IPv6 address (`::ffff:1.2.3.4`, `::ffff:102:304`, a dual-stack socket's view of an
 * IPv4 client) becomes that IPv4 address; any other IPv6 address becomes its eight groups in
 * lowercase hex without leading zeros. A zone (`%eth0`) is dropped.
 */
export function canonicalAddress(raw: string): string | null {
  const trimmed = raw.trim();
  const zone = trimmed.indexOf('%');
  const address = zone === -1 ? trimmed : trimmed.slice(0, zone);
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;
  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hi = 0, lo = 0] = groups.slice(6);
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
  }
  return groups.map((g) => g.toString(16)).join(':');
}

/**
 * The rate-limit key of an address. One IPv6 subscriber usually holds a whole /64, so IPv6
 * addresses are keyed by their first four groups; otherwise a client could rotate addresses.
 * Addresses inside ::/64 (`::1`, `::`, IPv4-compatible forms) belong to no subscriber prefix, so
 * each is its own key instead of sharing one with every other address there.
 */
export function addressKey(address: string): string {
  const value = canonicalAddress(address) ?? address.trim().toLowerCase();
  if (!value.includes(':')) return value;
  const groups = value.split(':');
  if (groups.slice(0, 4).every((g) => g === '0')) return value;
  return groups.slice(0, 4).join(':') + '::/64';
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Where the client address came from: the socket, a proven proxy, or nowhere (unknown). Logged
 * with every request, so traffic of a proxy that stopped sending addresses shows up.
 */
export type ClientSource = 'socket' | 'proxy' | 'unknown';

export interface Client {
  readonly address: string | null;
  readonly source: ClientSource;
}

/**
 * The client of a request, for rate limiting. Forwarding headers from anyone but a proven proxy
 * are ignored and the socket counts. A proven proxy names the client in exactly one value; a list
 * (or a repeated header, which Node joins with ", ") cannot have come from it unaltered, and no
 * entry of it can be trusted, so the address is then unknown, like a missing or malformed one.
 * Callers limit unknown clients per point, never not at all.
 */
export function resolveClient(req: IncomingMessage, trust: ProxyTrustConfig): Client {
  const socket = canonicalAddress(req.socket.remoteAddress ?? '');
  const presented = req.headers[PROXY_SECRET_HEADER];
  const trusted =
    trust.secret !== null &&
    typeof presented === 'string' &&
    timingSafeEqual(digest(presented), digest(trust.secret)) &&
    (trust.addresses.length === 0 ||
      (socket !== null && trust.addresses.some((entry) => canonicalAddress(entry) === socket)));
  if (!trusted) return { address: socket, source: socket === null ? 'unknown' : 'socket' };
  const forwarded = req.headers[CLIENT_ADDRESS_HEADER];
  const address =
    typeof forwarded === 'string' && !forwarded.includes(',') ? canonicalAddress(forwarded) : null;
  return { address, source: address === null ? 'unknown' : 'proxy' };
}

/** The client address used for rate limiting, or null when it is unknown (see resolveClient). */
export const clientAddress = (req: IncomingMessage, trust: ProxyTrustConfig): string | null =>
  resolveClient(req, trust).address;
