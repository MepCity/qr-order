import { en } from './en';
import {
  canonicalTag,
  negotiateLocale,
  preferenceList,
  primaryLanguage,
  type Preferences,
} from './locale';
import { tr } from './tr';

/*
 * Interface text of the guest storefront (docs/ceviri-katmani.md). Menu content (names, labels)
 * comes localised from the API; only the storefront's own words live in these catalogs.
 */

/** Forms keyed by Intl.PluralRules category; `other` is always there. */
export type PluralMessage = { readonly other: string } & Readonly<
  Partial<Record<Exclude<Intl.LDMLPluralRule, 'other'>, string>>
>;
export type Message = string | PluralMessage;

export type MessageKey = keyof typeof tr;
/** Every catalog has exactly the keys of the Turkish one; the compiler rejects a gap or an extra. */
export type Catalog = Readonly<Record<MessageKey, Message>>;
export type Params = Readonly<Record<string, string | number>>;

/** The catalogs shipped with the storefront, by language tag. Add a language here. */
export const CATALOGS: Readonly<Record<string, Catalog>> = { tr, en };
/** Catalog for content languages without their own, and for keys a catalog somehow lacks. */
export const FALLBACK_UI = 'en';
export const UI_LOCALES: readonly string[] = Object.keys(CATALOGS);

/** The catalog language for a content locale: exact tag, then its primary language, then `en`. */
export function resolveUi(locale: string): string {
  const tag = canonicalTag(locale);
  if (Object.hasOwn(CATALOGS, tag)) return tag;
  const language = primaryLanguage(tag);
  return Object.hasOwn(CATALOGS, language) ? language : FALLBACK_UI;
}

/**
 * The interface language before any menu is known (loading text, static pages, `<html lang>` as
 * first sent): the guest's preferences matched against the shipped catalogs.
 */
export const guessUi = (preferences: Preferences) =>
  negotiateLocale({
    available: UI_LOCALES,
    fallback: FALLBACK_UI,
    preferences: preferenceList(preferences),
  });

const plurals = new Map<string, Intl.PluralRules>();
const numbers = new Map<string, Intl.NumberFormat>();
function cached<T>(store: Map<string, T>, key: string, make: () => T): T {
  let value = store.get(key);
  if (!value) {
    value = make();
    store.set(key, value);
  }
  return value;
}

function messageText(ui: string, key: MessageKey, count: unknown): string {
  const catalog = CATALOGS[ui] ?? en;
  const message: Message = catalog[key] ?? en[key];
  if (typeof message === 'string') return message;
  const rule = cached(plurals, ui, () => new Intl.PluralRules(ui)).select(Number(count ?? 0));
  return (rule === 'other' ? undefined : message[rule]) ?? message.other;
}

/**
 * The message of `key` in catalog `ui` as pieces: literal text, and the parameters in their
 * places. Parameters may be anything (a React element, for instance a name marked with its own
 * `lang`); numbers are formatted for the language. A plural message chooses its form from
 * `params.count`. An unknown placeholder stays visible as written.
 */
export function translateParts<T>(
  ui: string,
  key: MessageKey,
  params: Readonly<Record<string, T | string | number>> = {},
): (T | string)[] {
  const text = messageText(ui, key, params.count);
  const format = cached(numbers, ui, () => new Intl.NumberFormat(ui));
  const parts: (T | string)[] = [];
  let last = 0;
  for (const match of text.matchAll(/\{(\w+)\}/g)) {
    const name = match[1] ?? '';
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(typeof value === 'number' ? format.format(value) : value);
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** The text of `key` in catalog `ui` with `{param}` replaced (translateParts, joined). */
export function translate(ui: string, key: MessageKey, params: Params = {}): string {
  return translateParts<string>(ui, key, params).join('');
}

/** The placeholders a message uses, all forms together (for the catalog tests). */
export function placeholders(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : Object.values(message);
  const names = texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ''));
  return [...new Set(names)].filter(Boolean).sort();
}
