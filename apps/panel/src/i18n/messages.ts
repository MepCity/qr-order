import { en } from './en';
import { canonicalTag, negotiateUiLocale, primaryLanguage, type Preferences } from './locale';
import { tr } from './tr';

export type PluralMessage = { readonly other: string } & Readonly<
  Partial<Record<Exclude<Intl.LDMLPluralRule, 'other'>, string>>
>;
export type Message = string | PluralMessage;
export type MessageKey = keyof typeof tr;
export type Catalog = Readonly<Record<MessageKey, Message>>;
export type Params = Readonly<Record<string, string | number>>;

export const CATALOGS: Readonly<Record<string, Catalog>> = { tr, en };
export const FALLBACK_UI = 'tr';
export const UI_LOCALES: readonly string[] = Object.keys(CATALOGS);

export function resolveUi(locale: string): string {
  const tag = canonicalTag(locale);
  if (Object.hasOwn(CATALOGS, tag)) return tag;
  const language = primaryLanguage(tag);
  return Object.hasOwn(CATALOGS, language) ? language : FALLBACK_UI;
}

export const guessUi = (preferences: Preferences): string =>
  negotiateUiLocale(UI_LOCALES, FALLBACK_UI, preferences);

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

export function translate(ui: string, key: MessageKey, params: Params = {}): string {
  return translateParts<string>(ui, key, params).join('');
}

export function placeholders(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : Object.values(message);
  const names = texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ''));
  return [...new Set(names)].filter(Boolean).sort();
}
