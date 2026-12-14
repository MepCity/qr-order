import { headers } from 'next/headers';
import { addProxyTrust, apiOrigin, panelOrigin, readCappedBytes } from '../api-upstream';
import type { Me } from '../lib/types';

const SERVER_ME_TIMEOUT_MS = 8_000;
const SERVER_ME_MAX_BYTES = 256 * 1024;

/**
 * Fetches GET /v1/admin/auth/me server-side using the browser's staff cookie and trusted-proxy
 * headers. Returns null when unauthenticated or unreachable. Never logs cookies.
 */
export async function getServerMe(): Promise<Me | null> {
  const inbound = await headers();
  const cookie = inbound.get('cookie');
  if (!cookie) return null;

  const outbound = new Headers({
    accept: 'application/json',
    cookie,
    origin: panelOrigin(),
    'x-qr-panel': '1',
  });
  addProxyTrust(outbound, inbound);

  try {
    const response = await fetch(new URL('/v1/admin/auth/me', apiOrigin()), {
      method: 'GET',
      headers: outbound,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(SERVER_ME_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const bytes = await readCappedBytes(response.body, SERVER_ME_MAX_BYTES);
    if (!bytes) return null;
    return JSON.parse(new TextDecoder().decode(bytes)) as Me;
  } catch {
    return null;
  }
}
