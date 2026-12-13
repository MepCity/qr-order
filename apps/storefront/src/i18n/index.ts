import { formatMoney } from './format';
import { canonicalTag, matchLocale } from './locale';
import {
  FALLBACK_UI,
  resolveUi,
  translate,
  translateParts,
  type MessageKey,
  type Params,
} from './messages';

export type { MessageKey, Params } from './messages';

/** Text keyed by language tag, as brand presentation values carry it (`@qr/guest-theme`). */
export type LocalizedLabel = Readonly<Record<string, string>>;

/** Everything a component needs to speak the guest's language. */
export interface I18n {
  /** The content locale: the language the menu was served in, and the document language. */
  readonly locale: string;
  /**
   * The catalog language of the interface text (resolveUi). Interface containers carry it as
   * `lang`, content nodes inside them carry `locale`: a branch language without a catalog shows
   * English interface text around content in its own language.
   */
  readonly ui: string;
  readonly t: (key: MessageKey, params?: Params) => string;
  /** A message whose parameters are elements (names with their own `lang`), as pieces. */
  readonly parts: <T>(
    key: MessageKey,
    params: Readonly<Record<string, T | string | number>>,
  ) => (T | string)[];
  /** An amount in minor units of `currency` (default: the menu's). */
  readonly money: (minor: number, currency?: string) => string;
  /** A count in the interface language's digits and grouping. */
  readonly number: (value: number) => string;
  /** `A, B and C` in the interface language. */
  readonly list: (items: readonly string[]) => string;
  /** A brand label in the content language: exact tag, primary language, `en`, first entry. */
  readonly pick: (label: LocalizedLabel) => PickedLabel;
  /** The name of a language in that language, for the language switcher: `Türkçe`, `English`. */
  readonly languageName: (tag: string) => string;
}

export function languageName(tag: string): string {
  try {
    const name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag);
    if (name && name !== tag) return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {}
  return tag.toUpperCase();
}

/** A brand label and the language it is actually in, for its `lang` attribute. */
export type PickedLabel = { readonly text: string; readonly lang: string | undefined };

export function pickLabel(label: LocalizedLabel, locale: string): PickedLabel {
  const keys = Object.keys(label);
  const key = matchLocale(locale, keys) ?? matchLocale(FALLBACK_UI, keys) ?? keys.sort()[0];
  return key === undefined ? { text: '', lang: undefined } : { text: label[key] ?? '', lang: key };
}

export function createI18n(locale: string, currency: string): I18n {
  const tag = canonicalTag(locale);
  const ui = resolveUi(tag);
  let lists: Intl.ListFormat | undefined;
  let numbers: Intl.NumberFormat | undefined;
  return {
    locale: tag,
    ui,
    t: (key, params) => translate(ui, key, params),
    parts: (key, params) => translateParts(ui, key, params),
    money: (minor, code = currency) => formatMoney(minor, code, tag),
    number: (value) => {
      numbers ??= new Intl.NumberFormat(ui);
      return numbers.format(value);
    },
    list: (items) => {
      lists ??= new Intl.ListFormat(ui, { type: 'conjunction' });
      return lists.format(items);
    },
    pick: (label) => pickLabel(label, tag),
    languageName,
  };
}

/**
 * The document title of a guest page: the venue and "Menu" once a menu is known, else "Menu · QR".
 * Never the QR token. The same on the server (generateMetadata) and after a language switch.
 */
export function menuTitle(i18n: Pick<I18n, 't'>, venue?: string): string {
  return venue ? venue + ' · ' + i18n.t('menu.title') : i18n.t('menu.title') + ' · QR';
}
