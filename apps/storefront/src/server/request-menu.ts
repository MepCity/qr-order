import { headers } from 'next/headers';
import { cache } from 'react';
import { requestPreferences } from '../i18n/request';
import type { InitialMenu } from '../components/menuLoad';
import { withinBudget } from './first-byte';
import { loadServerMenu } from './menu';

/**
 * How long the layouts wait for the menu before the page starts streaming. Within it the whole
 * menu is in the first HTML, `<html lang>` is its language and an unknown point answers 404.
 * After it, the loading notice is sent first and the menu follows in the same response; the
 * status is then already 200 (Next streams no status change), and `<html lang>` falls back to
 * the guest's interface language until the browser takes over.
 */
export const FIRST_BYTE_BUDGET_MS = 1000;

const logLine = (line: Record<string, unknown>) => console.warn(JSON.stringify(line));

/**
 * The menu of this page request. React's cache is per request, so the root layout, the point
 * layout, the metadata and the page share one fetch, and no request ever sees another's menu.
 */
const pending = cache((code: string) => {
  const menu = (async (): Promise<InitialMenu> => {
    try {
      const [preferences, inbound] = await Promise.all([requestPreferences(), headers()]);
      return await loadServerMenu({ code, preferences, inbound, log: logLine });
    } catch {
      return { kind: 'unavailable' };
    }
  })();
  // Decided once per request, so the root layout and the point layout always agree.
  return { menu, settled: withinBudget(menu, FIRST_BYTE_BUDGET_MS) };
});

/** The menu of this page request (see `pending`). Never rejects. */
export const requestMenu = (code: string): Promise<InitialMenu> => pending(code).menu;

/** The menu if it arrives within the first-byte budget of this request, else undefined. */
export const settledMenu = (code: string): Promise<InitialMenu | undefined> =>
  pending(code).settled;
