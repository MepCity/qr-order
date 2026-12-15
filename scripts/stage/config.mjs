import { isIP } from 'node:net';

/**
 * Fixed settings and input validation of the stage (the long-running test install, docs/deneme-
 * ortami.md). Pure functions only, so the tests can read them without Docker or a build.
 */

export const DEFAULT_PORTS = Object.freeze({
  api: 4180,
  web: 4181,
  panel: 4182,
  hook: 4183,
  webNext: 4191,
  panelNext: 4192,
  postgres: 54329,
});

/** init flag of each port. */
export const PORT_FLAGS = Object.freeze({
  api: 'api-port',
  web: 'web-port',
  panel: 'panel-port',
  hook: 'hook-port',
  webNext: 'web-next-port',
  panelNext: 'panel-next-port',
  postgres: 'postgres-port',
});

export const DEFAULTS = Object.freeze({
  container: 'qr-stage-postgres',
  volume: 'qr-stage-pgdata',
  image: 'postgres:16-alpine',
  database: 'qr_stage',
  ownerEmail: 'sahip@luwi.example',
});

/** The header the page edges write the client address into (the web servers' QR_CLIENT_ADDRESS_HEADER). */
export const CLIENT_HEADER = 'x-stage-client-address';

/** Cleanup job interval (as in the lab). The mail timer is off: mail is disabled on the stage. */
export const CLEANUP_INTERVAL_MS = 60_000;

const DOCKER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,62}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The three public origins: https, no path, query, credentials or trailing slash, all distinct.
 * Returns them as given; throws an Error naming every problem.
 *
 * @param {{ web?: string, panel?: string, hook?: string }} origins
 */
export function validateOrigins(origins) {
  const problems = [];
  for (const [name, raw] of Object.entries({
    web: origins.web,
    panel: origins.panel,
    hook: origins.hook,
  })) {
    const flag = '--' + name + '-origin';
    if (!raw) {
      problems.push(flag + ' is required');
      continue;
    }
    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (!url || url.protocol !== 'https:')
      problems.push(flag + ' must be an https origin such as https://host.example.ts.net');
    else if (url.origin !== raw || url.username || url.password)
      problems.push(flag + ' must be a bare origin (scheme, host, optional port; no path or /)');
  }
  if (!problems.length && new Set([origins.web, origins.panel, origins.hook]).size !== 3)
    problems.push('--web-origin, --panel-origin and --hook-origin must differ');
  if (problems.length) throw new Error(problems.join('; '));
  return { web: origins.web, panel: origins.panel, hook: origins.hook };
}

/**
 * Loopback ports from init flags (strings) over the defaults; all distinct, 1024–65535.
 *
 * @param {Record<string, string | undefined>} flags
 */
export function parsePorts(flags) {
  const ports = {};
  const problems = [];
  for (const [key, fallback] of Object.entries(DEFAULT_PORTS)) {
    const raw = flags[PORT_FLAGS[key]];
    const port = raw === undefined ? fallback : /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      problems.push('--' + PORT_FLAGS[key] + ' must be a port between 1024 and 65535');
    ports[key] = port;
  }
  if (!problems.length && new Set(Object.values(ports)).size !== Object.keys(ports).length)
    problems.push('every port must differ');
  if (problems.length) throw new Error(problems.join('; '));
  return Object.freeze(ports);
}

/** A Docker container or volume name we may create (no option-like or odd names). */
export function dockerName(raw, flag) {
  if (!DOCKER_NAME.test(raw)) throw new Error(flag + ' must be 2–63 letters, digits, _ . or -');
  return raw;
}

export function ownerEmail(raw) {
  if (!EMAIL.test(raw) || raw.length > 254) throw new Error('--owner-email must be an address');
  return raw.toLowerCase();
}

/** --rate-limit-factor: unset means production defaults (the API's own default, 1). */
export function rateLimitFactor(raw) {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!/^\d+(\.\d+)?$/.test(raw) || value < 0.01 || value > 1000)
    throw new Error('--rate-limit-factor must be a number between 0.01 and 1000');
  return raw;
}

/** on | off | unset (the payments service's default, off). */
export function onOff(raw, flag) {
  if (raw === undefined) return null;
  if (raw !== 'on' && raw !== 'off') throw new Error(flag + ' must be on or off');
  return raw;
}

/** `::ffff:1.2.3.4` is an IPv4 peer on a dual-stack socket. */
export const plainAddress = (raw) => (raw ?? '').trim().replace(/^::ffff:(?=\d+\.)/i, '');

export function isLoopback(raw) {
  const address = plainAddress(raw);
  if (isIP(address) === 4) return address.startsWith('127.');
  return address === '::1' || address === '0:0:0:0:0:0:0:1';
}

/**
 * The client address a page or hook edge writes: the LAST entry of X-Forwarded-For when (and only
 * when) the TCP peer is loopback, i.e. Tailscale serve/funnel on this machine, which appends the
 * address it accepted; otherwise, or when that entry is not one IP address, the peer itself.
 *
 * @param {string | undefined} peer the socket's remote address
 * @param {string | string[] | undefined} forwardedFor
 */
export function clientAddressFor(peer, forwardedFor) {
  const socket = plainAddress(peer);
  if (!isLoopback(socket) || forwardedFor === undefined) return socket;
  const joined = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  const last = plainAddress(joined.split(',').at(-1));
  return isIP(last) ? last : socket;
}
