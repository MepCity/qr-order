// Shared by next.config.mjs (checked once when the server starts) and server proxy modules (per
// request), so a misconfigured server refuses to start instead of silently weakening rate limits.

const SECRET = /^[A-Za-z0-9_-]{32,256}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;

/**
 * How this server speaks for the browser to the API (docs/kararlar.md 09): the secret proves the
 * request comes from this proxy, the header names where the edge in front of it writes the client
 * address. Both or neither: a secret without an address makes every client look unknown to the
 * API, an address without a secret is never believed.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {{ secret: string, addressHeader: string } | null}
 */
export function proxyTrust(env) {
  const secret = env.QR_PROXY_SECRET || '';
  const header = (env.QR_CLIENT_ADDRESS_HEADER || '').toLowerCase();
  if (!secret && !header) return null;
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
