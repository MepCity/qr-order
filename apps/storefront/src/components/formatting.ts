import type { Lang } from '../types';
const prices = {
  tr: new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }),
};
export function formatPrice(amount: number, lang: Lang) {
  return prices[lang].format(amount / 100) + '\u00a0₺';
}
export function pointLabel(label: string, lang: Lang) {
  return lang === 'tr'
    ? label
    : label
        .replace('Salon', 'Indoor')
        .replace('Bahçe', 'Garden')
        .replace('Masa', 'Table')
        .replace('Oda', 'Room');
}
/** English names fall back to the Turkish name when a translation is missing. */
export function localName(entry: { name: string; nameEn?: string | null | undefined }, lang: Lang) {
  return lang === 'en' ? entry.nameEn?.trim() || entry.name : entry.name;
}
