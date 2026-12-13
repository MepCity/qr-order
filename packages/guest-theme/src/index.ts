import { imageFor } from './luwi.js';

type Label = Readonly<Record<'tr' | 'en', string>>;

// Only presentation values belong here. Prices, availability and payment options
// must always come from the point's API response.
export interface GuestTheme {
  readonly key: string;
  readonly wordmark?: { name: string; subtitle: string; accessibleName: string };
  readonly cover?: string;
  readonly title: Label;
  readonly link?: { categoryId: string; label: Label };
  readonly selection: Label;
  readonly featured: readonly string[];
  readonly categoryOrder: readonly string[];
  readonly photoFor: (id: string) => string | undefined;
}

const standard: GuestTheme = {
  key: 'default',
  title: { tr: 'Menü', en: 'Menu' },
  selection: { tr: 'Seçki', en: 'Picks' },
  featured: [],
  categoryOrder: [],
  photoFor: () => undefined,
};
const luwi: GuestTheme = {
  key: 'luwi',
  wordmark: { name: 'luwi', subtitle: 'HOUSE COFFEE', accessibleName: 'Luwi House Coffee' },
  cover: '/house.webp',
  title: { tr: 'Kahve molası', en: 'Coffee break' },
  link: {
    categoryId: 'sicak-kahveler',
    label: { tr: 'Sıcak kahveleri keşfet', en: 'Explore hot coffees' },
  },
  selection: { tr: 'Luwi Seçkisi', en: 'Luwi Picks' },
  featured: ['iced-latte', 'frambuazli-cheesecake', 'cappuccino', 'cevizli-brownie'],
  categoryOrder: ['sicak-kahveler', 'soguk-kahveler', 'tatlilar', 'kampanyalar', 'kahvalti'],
  photoFor: imageFor,
};
export function guestTheme(brand: string): GuestTheme {
  return brand === 'luwi' ? luwi : standard;
}
