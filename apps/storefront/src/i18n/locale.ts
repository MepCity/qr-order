/*
 * Locale selection for the guest storefront. Pure functions: they run in the browser today and on
 * the server once the menu is rendered there (task C3), from the cookie and Accept-Language.
 *
 * Mirrors parseAcceptLanguage and negotiateLocale in @qr/domain (packages/domain/src/i18n.ts),
 * which the API uses for `?locale=` and Accept-Language. The storefront does not depend on
 * @qr/domain; keep both in step (docs/ceviri-katmani.md).
 */

/** Same as LOCALE_PATTERN in @qr/domain: a primary language with an optional region. */
export const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** The guest's explicit language choice. Read by the server on the next request (C3). */
export const LOCALE_COOKIE = 'qr-locale';
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export const isLocale = (value: unknown): value is string =>
  typeof value === 'string' && LOCALE_PATTERN.test(value);

/** `en-gb` → `en-GB`; anything that is not a language tag stays as it is and never matches. */
export function canonicalTag(tag: string): string {
  const [language = '', region] = tag.trim().split('-');
  return region ? language.toLowerCase() + '-' + region.toUpperCase() : language.toLowerCase();
}

/** The language part of a tag: `en-GB` → `en`. */
export const primaryLanguage = (tag: string) => canonicalTag(tag).split('-')[0] ?? '';

/** Parses an Accept-Language header into tags ordered by preference. Malformed parts are skipped. */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  const weighted: { tag: string; quality: number; order: number }[] = [];
  for (const [order, part] of header.split(',').slice(0, 20).entries()) {
    const [rawTag, ...params] = part.trim().split(';');
    const tag = rawTag?.trim();
    if (!tag || tag === '*' || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) continue;
    let quality: number | undefined = 1;
    for (const param of params) {
      if (!/^\s*q\s*=/.test(param)) continue;
      const match = /^\s*q\s*=\s*(0(\.\d{0,3})?|1(\.0{0,3})?)\s*$/.exec(param);
      quality = match?.[1] === undefined ? undefined : Number(match[1]);
    }
    if (quality !== undefined && quality > 0) weighted.push({ tag, quality, order });
  }
  return weighted
    .sort((a, b) => b.quality - a.quality || a.order - b.order)
    .map((entry) => entry.tag);
}

/** The best offered match for one preference: exact tag, its primary language, a regional variant. */
export function matchLocale(raw: string, available: readonly string[]): string | undefined {
  const tag = canonicalTag(raw);
  if (available.includes(tag)) return tag;
  const language = tag.split('-')[0] ?? '';
  if (available.includes(language)) return language;
  return available.find((locale) => locale.split('-')[0] === language);
}

export interface LocaleRequest {
  /** Locales the branch offers. */
  readonly available: readonly string[];
  /** The branch default; used when no preference is offered. */
  readonly fallback: string;
  /** In order: the stored explicit choice, then the browser languages. Blanks are skipped. */
  readonly preferences: readonly (string | null | undefined)[];
}

/** The first preference the branch offers (matchLocale), else the branch default. */
export function negotiateLocale({ available, fallback, preferences }: LocaleRequest): string {
  for (const preference of preferences) {
    if (!preference) continue;
    const match = matchLocale(preference, available);
    if (match) return match;
  }
  return fallback;
}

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
