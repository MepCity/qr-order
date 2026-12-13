/**
 * Language tags accepted for guest-facing text: a primary language with an optional region
 * (`tr`, `en`, `en-GB`). The same pattern is enforced by `is_locale()` in the database.
 */
export const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** Guest-facing text keyed by language tag, e.g. `{ "tr": "Çay", "en": "Tea" }`. */
export type LocalizedText = Readonly<Record<string, string>>;

export function isLocale(value: unknown): value is string {
  return typeof value === 'string' && LOCALE_PATTERN.test(value);
}

/** A non-empty object of locale → non-blank string. Mirrors `is_localized_text()` in SQL. */
export function isLocalizedText(value: unknown): value is LocalizedText {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(([key, text]) => isLocale(key) && typeof text === 'string' && !!text.trim())
  );
}

/** The locales from `required` that `text` lacks. */
export function missingLocales(text: LocalizedText, required: readonly string[]): string[] {
  return required.filter((locale) => !Object.hasOwn(text, locale));
}

/**
 * Picks the text for `locale`, then for `fallback` (the branch default), then the first entry in
 * key order so a guest never sees an empty label, even for data written before a locale existed.
 */
export function localize(text: LocalizedText, locale: string, fallback: string): string {
  const direct = Object.hasOwn(text, locale) ? text[locale] : undefined;
  if (direct) return direct;
  const preferred = Object.hasOwn(text, fallback) ? text[fallback] : undefined;
  if (preferred) return preferred;
  const first = Object.keys(text).sort()[0];
  return first === undefined ? '' : (text[first] ?? '');
}

interface Weighted {
  readonly tag: string;
  readonly quality: number;
  readonly order: number;
}

/** Parses an Accept-Language header into tags ordered by preference. Malformed parts are skipped. */
export function parseAcceptLanguage(header: string | undefined): string[] {
  if (!header) return [];
  const weighted: Weighted[] = [];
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

/** `en-gb` → `en-GB`; anything that is not a language tag stays as it is and never matches. */
export function canonicalTag(tag: string): string {
  const [language = '', region] = tag.split('-');
  return region ? language.toLowerCase() + '-' + region.toUpperCase() : language.toLowerCase();
}

/**
 * The best offered match for one preference: the exact tag, then its primary language, then any
 * offered regional variant of that language. Undefined when the language is not offered at all.
 */
export function matchLocale(raw: string, available: readonly string[]): string | undefined {
  const tag = canonicalTag(raw);
  if (available.includes(tag)) return tag;
  const language = tag.split('-')[0] ?? '';
  if (available.includes(language)) return language;
  return available.find((locale) => locale.split('-')[0] === language);
}

/** The match (matchLocale) of the first preference that has one; blanks are skipped. */
export function firstOffered(
  available: readonly string[],
  preferences: readonly (string | null | undefined)[],
): string | undefined {
  for (const preference of preferences) {
    if (!preference) continue;
    const match = matchLocale(preference, available);
    if (match) return match;
  }
  return undefined;
}

export interface LocaleRequest {
  /** Locales the branch offers. */
  readonly available: readonly string[];
  /** The branch default; always one of `available`. */
  readonly fallback: string;
  /** Explicit choice (`?locale=`); wins over the header when the branch offers it. */
  readonly requested?: string | undefined;
  readonly acceptLanguage?: string | undefined;
}

/**
 * Chooses the response locale: the explicit request, then Accept-Language preferences (exact tag,
 * then its primary language, then any offered regional variant), then the branch default. The
 * guest storefront applies the same rule (firstOffered) to its own preference list.
 */
export function negotiateLocale(request: LocaleRequest): string {
  const candidates = [request.requested, ...parseAcceptLanguage(request.acceptLanguage)];
  return firstOffered(request.available, candidates) ?? request.fallback;
}
