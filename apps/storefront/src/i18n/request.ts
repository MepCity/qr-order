import { cookies, headers } from 'next/headers';
import { LOCALE_COOKIE, isLocale, parseAcceptLanguage, type Preferences } from './locale';

/** The guest's language preferences from the request: the stored choice, then Accept-Language. */
export async function requestPreferences(): Promise<Preferences> {
  const [jar, list] = await Promise.all([cookies(), headers()]);
  const stored = jar.get(LOCALE_COOKIE)?.value;
  const browser = parseAcceptLanguage(list.get('accept-language') ?? undefined);
  return isLocale(stored) ? { stored, browser } : { browser };
}
