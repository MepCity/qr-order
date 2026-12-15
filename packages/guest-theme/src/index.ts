import { imageFor } from './luwi.js';

/**
 * Brand copy keyed by language tag, like LocalizedText in @qr/domain. The storefront picks the
 * content language, then its primary language, then `en`, then any entry; a brand may cover only
 * some of a branch's languages.
 */
export type Label = Readonly<Record<string, string>>;

// Only presentation values belong here. Prices, availability and payment options
// must always come from the point's API response.
export interface GuestTheme {
  readonly key: string;
  readonly wordmark?: { name: string; subtitle: string; accessibleName: string };
  /** Page heading; without it the storefront's own word for "Menu" is used. */
  readonly title?: Label;
  /** Heading of the featured picks; without it the storefront's own word is used. */
  readonly selection?: Label;
  /** Optional one-sentence showcase copy keyed by featured product id. */
  readonly showcaseCopy?: Readonly<Record<string, Label>>;
  /**
   * Extra words that keep Latin/English upper-casing on Turkish/Azerbaijani menus.
   * Menu data carries no per-name language, so this is a presentation-level workaround.
   */
  readonly latinWords?: readonly string[];
  readonly featured: readonly string[];
  readonly photoFor: (id: string) => string | undefined;
}

const standard: GuestTheme = {
  key: 'default',
  featured: [],
  photoFor: () => undefined,
};
const luwi: GuestTheme = {
  key: 'luwi',
  wordmark: { name: 'luwi', subtitle: 'HOUSE COFFEE', accessibleName: 'Luwi House Coffee' },
  title: { tr: 'Kahve molası', en: 'Coffee break' },
  selection: { tr: 'Luwi seçkisi', en: 'Luwi picks' },
  latinWords: ['luwi'],
  featured: ['iced-latte', 'frambuazli-cheesecake', 'cappuccino', 'cevizli-brownie'],
  photoFor: imageFor,
};
export function guestTheme(brand: string): GuestTheme {
  return brand === 'luwi' ? luwi : standard;
}
