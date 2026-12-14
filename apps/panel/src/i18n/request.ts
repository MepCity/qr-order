import { cookies, headers } from 'next/headers';
import { PANEL_LOCALE_COOKIE, isLocale, parseAcceptLanguage, type Preferences } from './locale';

export async function requestPanelPreferences(): Promise<Preferences> {
  const [jar, list] = await Promise.all([cookies(), headers()]);
  const stored = jar.get(PANEL_LOCALE_COOKIE)?.value;
  const browser = parseAcceptLanguage(list.get('accept-language') ?? undefined);
  return isLocale(stored) ? { stored, browser } : { browser };
}
