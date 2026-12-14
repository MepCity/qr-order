// Shared by next.config.mjs (checked once when the server starts) and server proxy modules (per
// request), so a misconfigured server refuses to start instead of silently weakening rate limits
// or sending staff traffic to a default address.

/**
 * Local mode as the API defines it (apps/api/src/config.ts): QR_MODE=local, set by the lab
 * (scripts/lab.mjs) for demo and test runs. Only there may settings fall back to loopback.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function isLocalMode(env) {
  return env.QR_MODE === 'local';
}

const LOOPBACK_DEFAULTS = Object.freeze({
  QR_API_ORIGIN: 'http://127.0.0.1:3180',
  QR_STOREFRONT_ORIGIN: 'http://127.0.0.1:3181',
  QR_PANEL_ORIGIN: 'http://127.0.0.1:3182',
});

/** Browsers reach these two; outside local mode they must be served over TLS. */
const BROWSER_FACING = new Set(['QR_STOREFRONT_ORIGIN', 'QR_PANEL_ORIGIN']);

/**
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {'QR_API_ORIGIN' | 'QR_STOREFRONT_ORIGIN' | 'QR_PANEL_ORIGIN'} name
 * @returns {string}
 */
function originOf(env, name) {
  const local = isLocalMode(env);
  const raw = env[name] || (local ? LOOPBACK_DEFAULTS[name] : '');
  if (!raw) throw new Error(`${name} is required outside local mode (QR_MODE=local).`);
  // A bare origin: scheme, host and optional port; no path, query, fragment or userinfo.
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || url.origin !== raw || !['http:', 'https:'].includes(url.protocol))
    throw new Error(`${name} must be a bare origin such as https://panel.example.com.`);
  if (!local && BROWSER_FACING.has(name) && url.protocol !== 'https:')
    throw new Error(`${name} must use https outside local mode.`);
  return url.origin;
}

/**
 * The three origins this server works with, validated: the API it forwards to, the storefront
 * whose links it prints as QR codes and its own public origin (CSRF check, Origin to the API).
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ api: string, storefront: string, panel: string }}
 */
export function panelOrigins(env) {
  return {
    api: originOf(env, 'QR_API_ORIGIN'),
    storefront: originOf(env, 'QR_STOREFRONT_ORIGIN'),
    panel: originOf(env, 'QR_PANEL_ORIGIN'),
  };
}

/**
 * Everything the server checks at start: the origins and the proxy trust pair.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function checkPanelConfig(env) {
  panelOrigins(env);
  proxyTrust(env);
}

const SECRET = /^[A-Za-z0-9_-]{32,256}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;

/**
 * How this server speaks for the browser to the API (docs/kararlar.md 09): the secret proves the
 * request comes from this proxy, the header names where the edge in front of it writes the client
 * address. Both or neither: a secret without an address makes every client look unknown to the
 * API, an address without a secret is never believed. Neither is accepted only in local mode:
 * elsewhere the API would see every staff request as coming from this server's own address.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ secret: string, addressHeader: string } | null}
 */
export function proxyTrust(env) {
  const secret = env.QR_PROXY_SECRET || '';
  const header = (env.QR_CLIENT_ADDRESS_HEADER || '').toLowerCase();
  if (!secret && !header) {
    if (isLocalMode(env)) return null;
    throw new Error(
      'QR_PROXY_SECRET and QR_CLIENT_ADDRESS_HEADER are required outside local mode (QR_MODE=local).',
    );
  }
  if (!secret || !header)
    throw new Error(
      'QR_PROXY_SECRET and QR_CLIENT_ADDRESS_HEADER must be set together (docs/kararlar.md 09).',
    );
  if (!SECRET.test(secret))
    throw new Error('QR_PROXY_SECRET must be 32–256 characters of A–Z, a–z, 0–9, _ or -.');
  // x-qr-* headers from the browser are dropped, so such a name could never carry an address.
  if (!HEADER.test(header) || header.startsWith('x-qr-'))
    throw new Error('QR_CLIENT_ADDRESS_HEADER must be a header name outside x-qr-*.');
  return { secret, addressHeader: header };
}
