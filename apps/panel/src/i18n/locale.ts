import { canonicalTag, firstOffered, isLocale } from '@qr/domain';

export { canonicalTag, isLocale, matchLocale, parseAcceptLanguage } from '@qr/domain';

/** Panel operator UI language preference cookie (distinct from storefront's qr-locale). */
export const PANEL_LOCALE_COOKIE = 'qr-panel-locale';
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export const primaryLanguage = (tag: string) => canonicalTag(tag).split('-')[0] ?? '';

export interface Preferences {
  readonly stored?: string;
  readonly browser: readonly string[];
}

export const preferenceList = ({ stored, browser }: Preferences): string[] => [
  ...(stored ? [stored] : []),
  ...browser,
];

export const negotiateUiLocale = (
  available: readonly string[],
  fallback: string,
  preferences: Preferences,
): string => firstOffered(available, preferenceList(preferences)) ?? fallback;

export function storedPanelLocale(cookies: string | null | undefined): string | undefined {
  for (const part of (cookies ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name !== PANEL_LOCALE_COOKIE) continue;
    let tag: string;
    try {
      tag = decodeURIComponent(value.join('='));
    } catch {
      return undefined;
    }
    return isLocale(tag) ? tag : undefined;
  }
  return undefined;
}

export function panelLocaleCookie(locale: string, secure: boolean): string {
  return (
    PANEL_LOCALE_COOKIE +
    '=' +
    encodeURIComponent(locale) +
    '; Path=/; Max-Age=' +
    COOKIE_MAX_AGE +
    '; SameSite=Lax' +
    (secure ? '; Secure' : '')
  );
}
