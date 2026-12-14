'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPanelI18n, type PanelI18n } from './index';
import { panelLocaleCookie } from './locale';

interface I18nContextValue {
  readonly i18n: PanelI18n;
  readonly setLocale: (next: string) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  initialLocale,
  children,
}: {
  initialLocale: string;
  children: ReactNode;
}) {
  const [locale, setLocaleState] = useState(initialLocale);
  const setLocale = useCallback((next: string) => {
    setLocaleState(next);
    document.documentElement.lang = next;
    try {
      document.cookie = panelLocaleCookie(next, window.location.protocol === 'https:');
    } catch {}
  }, []);
  const i18n = useMemo(() => createPanelI18n(locale), [locale]);
  const value = useMemo(() => ({ i18n, setLocale }), [i18n, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
