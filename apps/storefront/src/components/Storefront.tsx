'use client';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createI18n, menuTitle } from '../i18n';
import { localeCookie, negotiateLocale, type Preferences } from '../i18n/locale';
import { guessUi } from '../i18n/messages';
import type { MenuData } from '../types';
import Menu from './Menu';
import { TOKEN_PATTERN, toMenuData } from './menuData';
import { fetchMenu, loadMenu, type InitialMenu } from './menuLoad';
import { menuRetryDelay, pause } from './menuRetry';
import { IDLE, requestRefresh, requestSwitch, settle, type SwitchState } from './menuSwitch';
import PointNotice, { type PointProblem } from './PointNotice';
import Shopping, { type GuestRuntime } from './Shopping';
import { purgeSent } from './sent';
import { forgetLegacyKeys, storageSlot } from './storageSlot';

type Loaded = { data: MenuData; slot: string };

/** Remembers an explicit language choice for every venue, readable by the server. */
function rememberChoice(locale: string) {
  try {
    document.cookie = localeCookie(locale, location.protocol === 'https:');
  } catch {}
}

const fromInitial = (initial: InitialMenu): Loaded | PointProblem =>
  initial.kind === 'menu' ? { data: initial.data, slot: initial.slot } : initial.kind;

/**
 * The guest page of one point. The server fetched the first menu (src/server/menu.ts) and renders
 * this component with it, so the page is complete before any script runs and the browser does not
 * ask for the menu again. From then on the browser fetches through /api/v1 (src/proxy.ts): to
 * switch the language, to refresh after a refused order, and to retry when the server could not
 * get the menu (a 429 is retried automatically, menuRetry.ts, the server's attempt counting as
 * the first).
 */
export default function Storefront({
  token: code,
  preferences,
  initial,
  runtime,
}: {
  token: string;
  /** From the request: the stored choice and Accept-Language (src/i18n/request.ts). */
  preferences: Preferences;
  initial: InitialMenu;
  /** Server settings for the browser: lab poll interval, local mode (src/poll-config.mjs). */
  runtime: GuestRuntime;
}) {
  // 0 is the server's answer; every manual retry counts up and fetches in the browser.
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<Loaded | 'loading' | PointProblem>(() => fromInitial(initial));
  // Which menu request may change the screen (menuSwitch.ts). The ref is read by requests as
  // they finish; the state renders the selector and the notices.
  const switches = useRef<SwitchState>(IDLE);
  const [switchView, setSwitchView] = useState<SwitchState>(IDLE);
  const commit = useCallback((next: SwitchState) => {
    switches.current = next;
    setSwitchView(next);
  }, []);
  const choice = useRef(preferences);
  /** The locale on screen, read synchronously by requests. */
  const shown = useRef<string | undefined>(
    initial.kind === 'menu' ? initial.data.locale : undefined,
  );
  const data = typeof state === 'object' ? state.data : undefined;
  const fallbackUi = useMemo(() => guessUi(preferences), [preferences]);
  const locale = data?.locale ?? fallbackUi;
  const currency = data?.currency ?? 'XXX';
  const i18n = useMemo(() => createI18n(locale, currency), [locale, currency]);
  const venue = data?.venue;

  // The server sent both for the first menu; they follow the menu in the browser from then on.
  useEffect(() => {
    document.documentElement.lang = i18n.locale;
    document.title = menuTitle(i18n, venue);
  }, [i18n, venue]);
  useEffect(() => {
    forgetLegacyKeys();
    purgeSent();
  }, []);
  const retryAfter = initial.kind === 'busy' ? initial.retryAfter : undefined;
  useEffect(() => {
    // The server's menu needs nothing more; its 429 is retried after the delay it asked for.
    if (attempt === 0 && retryAfter === undefined) return;
    if (!TOKEN_PATTERN.test(code)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    async function load() {
      try {
        if (attempt === 0)
          await pause(menuRetryDelay(retryAfter ?? null, 0) ?? 0, controller.signal);
        // Without an Accept-Language header on the request, the browser's own list stands in.
        const known = choice.current;
        const preferred: Preferences = known.browser.length
          ? known
          : { ...known, browser: [...navigator.languages] };
        const [loaded, slot] = await Promise.all([
          loadMenu(code, preferred, controller.signal, undefined, {
            firstAttempt: attempt === 0 ? 1 : 0,
          }),
          storageSlot(code),
        ]);
        if (controller.signal.aborted) return;
        if (typeof loaded === 'string') {
          setState(loaded);
          return;
        }
        shown.current = loaded.locale;
        setState({ data: loaded, slot });
      } catch {
        if (!controller.signal.aborted) setState('unavailable');
      }
    }
    void load();
    return () => controller.abort();
  }, [code, attempt, retryAfter]);

  const show = useCallback((next: MenuData) => {
    shown.current = next.locale;
    setState((current) => (typeof current === 'object' ? { ...current, data: next } : current));
  }, []);

  /** One menu request, as menuSwitch.ts counts it: the menu, or undefined when it failed. */
  const request = useCallback(
    async (target: string | undefined) => {
      try {
        const result = await fetchMenu(code, target, AbortSignal.timeout(30000));
        return typeof result === 'string' ? undefined : toMenuData(result);
      } catch {
        return undefined;
      }
    },
    [code],
  );

  /**
   * Switches the content language. Every switch fetches the menu again, so prices and
   * availability are never older than what is on screen; the current menu stays until the new
   * one arrives, and only the newest request is applied. The basket, the open category and the
   * search live in Shopping and Menu, which stay mounted; only `data` changes. The choice is
   * stored once the menu in that language is shown.
   */
  const changeLocale = useCallback(
    async (next: string, remember = true) => {
      const started = requestSwitch(switches.current, next, shown.current);
      commit(started.state);
      if (!started.fetch) return;
      const menu = await request(next);
      const settled = settle(switches.current, started.state.generation, {
        kind: 'switch',
        ok: !!menu,
        locale: menu?.locale ?? next,
      });
      if (settled.state === switches.current) return;
      commit(settled.state);
      if (!settled.apply || !menu) return;
      show(menu);
      if (!remember) return;
      choice.current = { ...choice.current, stored: next };
      rememberChoice(next);
    },
    [commit, request, show],
  );

  // The request carried no Accept-Language and there is no stored choice, so the server could
  // only negotiate an empty list: the browser's own languages decide once, through the same
  // switch a guest's choice uses (a later choice supersedes it) but without storing anything.
  useEffect(() => {
    if (initial.kind !== 'menu' || preferences.stored || preferences.browser.length > 0) return;
    const { locale: shownLocale, locales, defaultLocale } = initial.data;
    const wanted = negotiateLocale({
      available: locales,
      fallback: defaultLocale,
      preferences: [...navigator.languages],
    });
    if (wanted !== shownLocale) void changeLocale(wanted, false);
    // Once, after mount: what the server sent is the input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Fetches the shown menu again in place, keeping the bag and the page: after the server refused
   * a line (prices, availability, options), the basket is checked against what it sells now. It
   * supersedes a switch still loading, whose answer is then dropped. False when the menu could
   * not be fetched; the guest then gets the full reload.
   */
  const refreshMenu = useCallback(async () => {
    const started = requestRefresh(switches.current);
    commit(started);
    const menu = await request(shown.current);
    const settled = settle(switches.current, started.generation, {
      kind: 'refresh',
      ok: !!menu,
    });
    // A newer request (a switch chosen meanwhile) fetches a menu at least as fresh.
    if (settled.state === switches.current) return true;
    commit(settled.state);
    if (menu) show(menu);
    return !!menu;
  }, [commit, request, show]);

  if (state === 'loading')
    return (
      <main className="pointState" role="status">
        <p>{i18n.t('menu.loading')}</p>
        <span className="pointStateProgress" aria-hidden="true" />
      </main>
    );
  if (typeof state === 'string')
    return (
      <PointNotice problem={state} ui={i18n.ui}>
        {state !== 'invalid' && (
          <button
            type="button"
            onClick={() => {
              setState('loading');
              retry((v) => v + 1);
            }}
          >
            {i18n.t('action.retry')}
          </button>
        )}
      </PointNotice>
    );
  return (
    <Shopping
      data={state.data}
      code={code}
      slot={state.slot}
      i18n={i18n}
      refreshMenu={refreshMenu}
      onTableBusy={() => setState('tableBusy')}
      {...runtime}
    >
      {(props) => (
        <Menu
          {...props}
          data={state.data}
          i18n={i18n}
          switching={switchView.switching}
          switchFailed={switchView.failed}
          announced={switchView.announced}
          onLocaleChange={(next) => void changeLocale(next)}
        />
      )}
    </Shopping>
  );
}
