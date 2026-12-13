import { canonicalTag, firstOffered, isLocale } from '@qr/domain';

/*
 * Locale selection for the guest storefront, on the server (src/server/menu.ts, from the cookie
 * and Accept-Language) and in the browser. The rules themselves are @qr/domain's, the same the
 * API applies to `?locale=` and Accept-Language (docs/ceviri-katmani.md): only the storefront's
 * own pieces (the cookie, the preference list) live here.
 */

export {
  LOCALE_PATTERN,
  canonicalTag,
  isLocale,
  matchLocale,
  parseAcceptLanguage,
} from '@qr/domain';

/** The guest's explicit language choice, read by the server page and the browser. */
export const LOCALE_COOKIE = 'qr-locale';
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** The language part of a tag: `en-GB` → `en`. */
export const primaryLanguage = (tag: string) => canonicalTag(tag).split('-')[0] ?? '';

export interface LocaleRequest {
  /** Locales the branch offers. */
  readonly available: readonly string[];
  /** The branch default; used when no preference is offered. */
  readonly fallback: string;
  /** In order: the stored explicit choice, then the browser languages. Blanks are skipped. */
  readonly preferences: readonly (string | null | undefined)[];
}

/** The first preference the branch offers (matchLocale in @qr/domain), else the branch default. */
export const negotiateLocale = ({ available, fallback, preferences }: LocaleRequest): string =>
  firstOffered(available, preferences) ?? fallback;

/** The guest's preferences as the storefront knows them: explicit choice first, then the browser. */
export interface Preferences {
  /** Explicit choice from the cookie, when it is a valid tag. */
  readonly stored?: string;
  /** Browser languages in preference order (Accept-Language, or navigator.languages). */
  readonly browser: readonly string[];
}

export const preferenceList = ({ stored, browser }: Preferences): string[] => [
  ...(stored ? [stored] : []),
  ...browser,
];

/** Reads the explicit choice from a Cookie header or `document.cookie`. */
export function storedLocale(cookies: string | null | undefined): string | undefined {
  for (const part of (cookies ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name !== LOCALE_COOKIE) continue;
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

/** The Set-Cookie value (or `document.cookie` assignment) that stores an explicit choice. */
export function localeCookie(locale: string, secure: boolean): string {
  return (
    LOCALE_COOKIE +
    '=' +
    encodeURIComponent(locale) +
    '; Path=/; Max-Age=' +
    COOKIE_MAX_AGE +
    '; SameSite=Lax' +
    (secure ? '; Secure' : '')
  );
}
