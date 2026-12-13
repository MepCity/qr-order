'use client';
import { useState, useEffect, useCallback } from 'react';
import { QrCode } from 'lucide-react';
import type { Lang, MenuData } from '../types';
import Menu from './Menu';
import { TOKEN_PATTERN, isApiMenu, toMenuData } from './menuData';
import { menuRetryDelay, pause } from './menuRetry';
import Shopping from './Shopping';
import { forgetLegacyKeys, storageSlot } from './storageSlot';

type Loaded = { data: MenuData; slot: string };

/** One locale of the guest menu, retrying 429 a bounded number of times (menuRetry.ts). */
async function fetchMenu(code: string, locale: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch('/api/v1/q/' + code + '/menu?locale=' + locale, {
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    if (response.status === 404) return 'invalid' as const;
    if (response.status === 429) {
      const wait = menuRetryDelay(response.headers.get('Retry-After'), attempt);
      if (wait === undefined) return 'busy' as const;
      await pause(wait, signal);
      continue;
    }
    if (!response.ok) throw Error();
    const body: unknown = await response.json();
    if (!isApiMenu(body)) throw Error();
    return body;
  }
}

/**
 * Names come localised from the API; the language switch stays instant, so the branch default
 * and English are fetched together. Unknown locales fall back to the branch default.
 */
async function fetchMenus(code: string, signal: AbortSignal) {
  const [primary, english] = await Promise.all([
    fetchMenu(code, 'tr', signal),
    fetchMenu(code, 'en', signal),
  ]);
  if (primary === 'invalid' || english === 'invalid') return 'invalid' as const;
  if (primary === 'busy' || english === 'busy') return 'busy' as const;
  return toMenuData(primary, english);
}

export default function Storefront({ token: code }: { token: string }) {
  const [lang, setLang] = useState<Lang>('tr');
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<Loaded | 'loading' | 'invalid' | 'unavailable' | 'busy'>(
    'loading',
  );
  useEffect(() => {
    try {
      if (sessionStorage.getItem('menu-language') === 'en') setLang('en');
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title =
      (typeof state === 'object' ? state.data.venue + ' · ' : '') +
      (lang === 'tr' ? 'Menü' : 'Menu');
  }, [lang, state]);
  useEffect(() => {
    if (!TOKEN_PATTERN.test(code)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    async function load() {
      try {
        forgetLegacyKeys();
        const [data, slot] = await Promise.all([
          fetchMenus(code, controller.signal),
          storageSlot(code),
        ]);
        if (controller.signal.aborted) return;
        if (typeof data === 'string') {
          setState(data);
          return;
        }
        setState({ data, slot });
      } catch {
        if (!controller.signal.aborted) setState('unavailable');
      }
    }
    void load();
    return () => controller.abort();
  }, [code, attempt]);
  /**
   * Fetches the menu again in place, keeping the bag and the page: after the server refused a
   * line (prices, availability, options), the basket is checked against what it sells now.
   * False when the menu could not be fetched; the guest then gets the full reload.
   */
  const refreshMenu = useCallback(async () => {
    try {
      const data = await fetchMenus(code, AbortSignal.timeout(30000));
      if (typeof data === 'string') return false;
      setState((current) => (typeof current === 'object' ? { ...current, data } : current));
      return true;
    } catch {
      return false;
    }
  }, [code]);
  const tr = lang === 'tr';
  if (state === 'loading')
    return (
      <main className="pointState" role="status">
        {tr ? 'Menü açılıyor…' : 'Loading menu…'}
      </main>
    );
  if (typeof state === 'string') {
    const invalid = state === 'invalid';
    const busy = state === 'busy';
    return (
      <main className="pointState" data-testid="point-error">
        <QrCode size={40} />
        <h1>
          {invalid
            ? tr
              ? 'Bu QR kod tanınmadı'
              : 'Unknown QR code'
            : busy
              ? tr
                ? 'Şu anda çok yoğunuz'
                : 'We are very busy right now'
              : tr
                ? 'Menüye ulaşılamıyor'
                : 'Menu unavailable'}
        </h1>
        <p>
          {invalid
            ? tr
              ? 'Masanızdaki veya odanızdaki kodu yeniden okutun.'
              : 'Scan the code at your table or in your room again.'
            : busy
              ? tr
                ? 'Birkaç saniye sonra tekrar deneyin.'
                : 'Please try again in a few seconds.'
              : tr
                ? 'Bağlantınızı kontrol edip tekrar deneyin.'
                : 'Check your connection and try again.'}
        </p>
        {!invalid && (
          <button
            onClick={() => {
              setState('loading');
              retry((v) => v + 1);
            }}
          >
            {tr ? 'Tekrar dene' : 'Try again'}
          </button>
        )}
      </main>
    );
  }
  return (
    <Shopping data={state.data} code={code} slot={state.slot} lang={lang} refreshMenu={refreshMenu}>
      {(props) => (
        <Menu
          {...props}
          data={state.data}
          lang={lang}
          onLangChange={(language) => {
            setLang(language);
            try {
              sessionStorage.setItem('menu-language', language);
            } catch {}
          }}
        />
      )}
    </Shopping>
  );
}
