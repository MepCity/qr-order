'use client';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { QrCode } from 'lucide-react';
import { createI18n } from '../i18n';
import { localeCookie, type Preferences } from '../i18n/locale';
import { guessUi, type MessageKey } from '../i18n/messages';
import type { MenuData } from '../types';
import Menu from './Menu';
import { TOKEN_PATTERN, toMenuData } from './menuData';
import { fetchMenu, loadMenu } from './menuLoad';
import { IDLE, requestRefresh, requestSwitch, settle, type SwitchState } from './menuSwitch';
import Shopping from './Shopping';
import { forgetLegacyKeys, storageSlot } from './storageSlot';

type Loaded = { data: MenuData; slot: string };
type Failure = 'invalid' | 'unavailable' | 'busy';

const failures: Record<Failure, { title: MessageKey; body: MessageKey }> = {
  invalid: { title: 'point.invalid.title', body: 'point.invalid.body' },
  busy: { title: 'point.busy.title', body: 'point.busy.body' },
  unavailable: { title: 'point.unavailable.title', body: 'point.unavailable.body' },
};

/** Remembers an explicit language choice for every venue, readable by the server (C3). */
function rememberChoice(locale: string) {
  try {
    document.cookie = localeCookie(locale, location.protocol === 'https:');
  } catch {}
}

export default function Storefront({
  token: code,
  preferences,
}: {
  token: string;
  /** From the request: the stored choice and Accept-Language (src/i18n/request.ts). */
  preferences: Preferences;
}) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<Loaded | 'loading' | Failure>('loading');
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
  const shown = useRef<string>(undefined);
  const data = typeof state === 'object' ? state.data : undefined;
  const fallbackUi = useMemo(() => guessUi(preferences), [preferences]);
  const locale = data?.locale ?? fallbackUi;
  const currency = data?.currency ?? 'XXX';
  const i18n = useMemo(() => createI18n(locale, currency), [locale, currency]);
  const venue = data?.venue;

  useEffect(() => {
    document.documentElement.lang = i18n.locale;
    document.title = (venue ? venue + ' · ' : '') + i18n.t('menu.title');
  }, [i18n, venue]);
  useEffect(() => {
    if (!TOKEN_PATTERN.test(code)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    async function load() {
      try {
        forgetLegacyKeys();
        // Without an Accept-Language header on the request, the browser's own list stands in.
        const known = choice.current;
        const preferred: Preferences = known.browser.length
          ? known
          : { ...known, browser: [...navigator.languages] };
        const [loaded, slot] = await Promise.all([
          loadMenu(code, preferred, controller.signal),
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
  }, [code, attempt]);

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
    async (next: string) => {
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
      choice.current = { ...choice.current, stored: next };
      rememberChoice(next);
    },
    [commit, request, show],
  );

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
        {i18n.t('menu.loading')}
      </main>
    );
  if (typeof state === 'string') {
    const copy = failures[state];
    return (
      <main className="pointState" data-testid="point-error">
        <QrCode size={40} />
        <h1>{i18n.t(copy.title)}</h1>
        <p>{i18n.t(copy.body)}</p>
        {state !== 'invalid' && (
          <button
            onClick={() => {
              setState('loading');
              retry((v) => v + 1);
            }}
          >
            {i18n.t('action.retry')}
          </button>
        )}
      </main>
    );
  }
  return (
    <Shopping data={state.data} code={code} slot={state.slot} i18n={i18n} refreshMenu={refreshMenu}>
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
