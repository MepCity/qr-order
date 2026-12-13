'use client';
import { useState, useEffect } from 'react';
import { QrCode } from 'lucide-react';
import type { Lang, MenuData } from '../types';
import Menu from './Menu';
import Shopping from './Shopping';

export default function Storefront({ code }: { code: string }) {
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
    if (!/^[a-z0-9-]{3,64}$/.test(code)) {
      setState('invalid');
      return;
    }
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/v1/points/' + code + '/menu', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (response.status === 404) {
          setState('invalid');
          return;
        }
        if (!response.ok) throw Error();
        // The checks below reject a body that does not look like a menu.
        const data = (await response.json()) as MenuData;
        // `mode` only switches the demo notices; it never decides whether the menu opens.
        if (
          !Array.isArray(data.items) ||
          !Array.isArray(data.categories) ||
          !data.policy ||
          !Array.isArray(data.policy.methods) ||
          !Number.isSafeInteger(data.policy.version)
        )
          throw Error();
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
