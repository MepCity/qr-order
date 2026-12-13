'use client';
import { useState, useEffect } from 'react';
import { QrCode } from 'lucide-react';
import type { Lang, MenuData } from '../types';
import Menu from './Menu';
import { TOKEN_PATTERN, isApiMenu, toMenuData } from './menuData';
import Shopping from './Shopping';

export default function Storefront({ token: code }: { token: string }) {
  const [lang, setLang] = useState<Lang>('tr');
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<MenuData | 'loading' | 'invalid' | 'unavailable'>('loading');
  useEffect(() => {
    try {
      if (sessionStorage.getItem('menu-language') === 'en') setLang('en');
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title =
      (typeof state === 'object' ? state.venue + ' · ' : '') + (lang === 'tr' ? 'Menü' : 'Menu');
  }, [lang, state]);
  useEffect(() => {
    if (!TOKEN_PATTERN.test(code)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    // Names come localised from the API; the language switch stays instant, so the branch default
    // and English are fetched together. Unknown locales fall back to the branch default.
    const fetchMenu = async (locale: string) => {
      const response = await fetch('/api/v1/q/' + code + '/menu?locale=' + locale, {
        cache: 'no-store',
        signal,
      });
      if (response.status === 404) return 'invalid' as const;
      if (!response.ok) throw Error();
      const body: unknown = await response.json();
      if (!isApiMenu(body)) throw Error();
      return body;
    };
    async function load() {
      try {
        const [primary, english] = await Promise.all([fetchMenu('tr'), fetchMenu('en')]);
        if (primary === 'invalid' || english === 'invalid') {
          setState('invalid');
          return;
        }
        const data: MenuData = toMenuData(primary, english);
        if (!controller.signal.aborted) setState(data);
      } catch {
        if (!controller.signal.aborted) setState('unavailable');
      }
    }
    void load();
    return () => controller.abort();
  }, [code, attempt]);
  const tr = lang === 'tr';
  if (state === 'loading')
    return (
      <main className="pointState" role="status">
        {tr ? 'Menü açılıyor…' : 'Loading menu…'}
      </main>
    );
  if (typeof state === 'string') {
    const invalid = state === 'invalid';
    return (
      <main className="pointState" data-testid="point-error">
        <QrCode size={40} />
        <h1>
          {invalid
            ? tr
              ? 'Bu QR kod tanınmadı'
              : 'Unknown QR code'
            : tr
              ? 'Menüye ulaşılamıyor'
              : 'Menu unavailable'}
        </h1>
        <p>
          {invalid
            ? tr
              ? 'Masanızdaki veya odanızdaki kodu yeniden okutun.'
              : 'Scan the code at your table or in your room again.'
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
    <Shopping data={state} code={code} lang={lang}>
      {(props) => (
        <Menu
          {...props}
          data={state}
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
