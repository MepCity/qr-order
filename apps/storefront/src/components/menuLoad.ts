import { negotiateLocale, preferenceList, type Preferences } from '../i18n/locale';
import type { MenuData } from '../types';
import { isApiMenu, toMenuData, type ApiMenu } from './menuData';
import { menuRetryDelay, pause } from './menuRetry';

/** What fetching needs from the outside world; replaced in tests. */
export interface MenuIo {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
}
const browserIo: MenuIo = { fetch: (url, init) => fetch(url, init), pause };

/**
 * The first menu of a page as the server fetched it (src/server/menu.ts), handed to the browser
 * with the page: the menu, or why there is none. `busy` keeps the API's Retry-After, so the
 * browser's automatic retry waits as long as it would have after its own request.
 */
export type InitialMenu =
  | { kind: 'menu'; data: MenuData; slot: string }
  | { kind: 'invalid' }
  | { kind: 'busy'; retryAfter: string | null }
  | { kind: 'unavailable' };

export interface FetchOptions {
  /**
   * How many attempts were already made (menuRetry.ts): the server page makes the first and
   * passes MENU_RETRIES to make no other; the browser continuing after it passes 1.
   */
  readonly firstAttempt?: number;
}

/**
 * One locale of the guest menu, retrying 429 a bounded number of times (menuRetry.ts). Without
 * `locale` the API chooses from the Accept-Language header of the request.
 */
export async function fetchMenu(
  code: string,
  locale: string | undefined,
  signal: AbortSignal,
  io: MenuIo = browserIo,
  { firstAttempt = 0 }: FetchOptions = {},
): Promise<ApiMenu | 'invalid' | 'busy'> {
  const query = locale ? '?locale=' + encodeURIComponent(locale) : '';
  for (let attempt = firstAttempt; ; attempt++) {
    const response = await io.fetch('/api/v1/q/' + code + '/menu' + query, {
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    if (response.status === 404) return 'invalid';
    if (response.status === 429) {
      const wait = menuRetryDelay(response.headers.get('Retry-After'), attempt);
      if (wait === undefined) return 'busy';
      await io.pause(wait, signal);
      continue;
    }
    if (!response.ok) throw Error();
    const body: unknown = await response.json();
    if (!isApiMenu(body)) throw Error();
    return body;
  }
}

/**
 * The menu in the guest's language. The first request carries the explicit choice, if any, and
 * otherwise lets the API negotiate from Accept-Language; the answer names the branch's locales,
 * and the same negotiation runs here over the full preference list (stored choice, browser
 * languages, branch default). Only when the two disagree (a proxy dropped the header, the browser
 * list differs from the header) is the menu fetched a second time, with its own 429 retries.
 */
export async function loadMenu(
  code: string,
  preferences: Preferences,
  signal: AbortSignal,
  io: MenuIo = browserIo,
  options: FetchOptions = {},
): Promise<MenuData | 'invalid' | 'busy'> {
  const first = await fetchMenu(code, preferences.stored, signal, io, options);
  if (typeof first === 'string') return first;
  const wanted = negotiateLocale({
    available: first.locales,
    fallback: first.defaultLocale,
    preferences: preferenceList(preferences),
  });
  if (wanted === first.locale) return toMenuData(first);
  // Its own full retry budget: a 429 the first request met must not shorten this one.
  const second = await fetchMenu(code, wanted, signal, io);
  return typeof second === 'string' ? second : toMenuData(second);
}
