import { formatDateTime, formatMoney, formatNumber } from './format';
import { resolveUi, translate, translateParts, type MessageKey, type Params } from './messages';

export type { MessageKey, Params } from './messages';

export interface PanelI18n {
  readonly ui: string;
  readonly t: (key: MessageKey, params?: Params) => string;
  readonly parts: <T>(
    key: MessageKey,
    params: Readonly<Record<string, T | string | number>>,
  ) => (T | string)[];
  readonly money: (minor: number, currency: string) => string;
  readonly dateTime: (iso: string) => string;
  readonly number: (value: number) => string;
}

export function createPanelI18n(locale: string): PanelI18n {
  const ui = resolveUi(locale);
  return {
    ui,
    t: (key, params) => translate(ui, key, params),
    parts: (key, params) => translateParts(ui, key, params),
    money: (minor, currency) => formatMoney(minor, currency, ui),
    dateTime: (iso) => formatDateTime(iso, ui),
    number: (value) => formatNumber(value, ui),
  };
}

export function languageName(tag: string): string {
  try {
    const name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag);
    if (name && name !== tag) return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {}
  return tag.toUpperCase();
}
