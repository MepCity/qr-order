import { createHash } from 'node:crypto';
import { addProxyTrust, apiOrigin } from '../api-upstream';
import type { Preferences } from '../i18n/locale';
import { TOKEN_PATTERN } from '../components/menuData';
import { loadMenu, type InitialMenu, type MenuIo } from '../components/menuLoad';
import { MENU_RETRIES } from '../components/menuRetry';

/*
 * The guest menu as the server-rendered page fetches it (docs/sunucuda-cizim.md). It goes to the
 * API directly, not through src/proxy.ts, but speaks with the same voice: the guest's
 * Accept-Language, this server's secret and the client address the edge wrote (api-upstream.ts),
 * so per-address rate limits and locale negotiation see what they see for a browser request.
 * Nothing is cached: every page request fetches its own menu.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The whole server fetch, both locales if a second is needed, ends after this long. */
export const SERVER_MENU_TIMEOUT_MS = 8000;

const API_PATH = '/api/v1/';

/** The storage slot of a point (storageSlot.ts computes the same in the browser). */
export const storageSlotOf = (code: string) =>
  createHash('sha256')
    .update('qr-storage:' + code)
    .digest('hex')
    .slice(0, 32);

/**
 * The point as the API logs it (apps/api/src/http.ts): the first 12 hex characters of the
 * token's SHA-256. Server log lines name it instead of the token, a bearer credential.
 */
export const pointTag = (code: string) =>
  createHash('sha256').update(code).digest('hex').slice(0, 12);

export interface ServerMenuRequest {
  readonly code: string;
  readonly preferences: Preferences;
  /** The page request's headers, as src/proxy.ts passed them on. */
  readonly inbound: Headers;
  readonly env?: Env;
  readonly fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  readonly signal?: AbortSignal;
  /** Called with a line for the server log when the API cannot be reached; never the token. */
  readonly log?: (line: Record<string, unknown>) => void;
}

/**
 * The headers of the server's menu request: the guest's language list and the trust headers,
 * nothing else of the page request (its cookies, the token-bearing Referer, x-qr-* of a browser).
 */
export function menuRequestHeaders(inbound: Headers, env?: Env): Headers {
  const headers = new Headers({ accept: 'application/json' });
  const language = inbound.get('accept-language');
  if (language) headers.set('accept-language', language);
  return addProxyTrust(headers, inbound, env);
}

/**
 * The menu of `code` in the guest's language, or why there is none. One attempt only: a 429 is
 * not waited out here, where it would hold the whole page, but handed to the browser, which
 * retries as it would after its own request (InitialMenu `busy`). Never throws.
 */
export async function loadServerMenu(request: ServerMenuRequest): Promise<InitialMenu> {
  const { code, preferences, inbound, env, log } = request;
  if (!TOKEN_PATTERN.test(code)) return { kind: 'invalid' };
  const origin = apiOrigin(env);
  const headers = menuRequestHeaders(inbound, env);
  const send = request.fetch ?? ((url: URL, init: RequestInit) => fetch(url, init));
  let retryAfter: string | null = null;
  let status: number | undefined;
  const io: MenuIo = {
    async fetch(path, init) {
      if (!path.startsWith(API_PATH)) throw new Error('Unexpected menu path');
      const response = await send(new URL('/v1/' + path.slice(API_PATH.length), origin), {
        ...init,
        headers,
        cache: 'no-store',
        redirect: 'error',
      });
      status = response.status;
      if (response.status === 429) retryAfter = response.headers.get('retry-after');
      return response;
    },
    pause: () => Promise.reject(new Error('The server makes one attempt')),
  };
  const signal = request.signal ?? AbortSignal.timeout(SERVER_MENU_TIMEOUT_MS);
  try {
    const menu = await loadMenu(code, preferences, signal, io, { firstAttempt: MENU_RETRIES });
    if (menu === 'invalid') return { kind: 'invalid' };
    if (menu === 'busy') return { kind: 'busy', retryAfter };
    return { kind: 'menu', data: menu, slot: storageSlotOf(code) };
  } catch (error) {
    log?.({
      level: 'warn',
      event: 'menu_unavailable',
      point: pointTag(code),
      ...(status === undefined ? {} : { status }),
      error: error instanceof Error ? error.name : typeof error,
    });
    return { kind: 'unavailable' };
  }
}
