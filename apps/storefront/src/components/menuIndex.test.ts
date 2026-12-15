import { describe, expect, it } from 'vitest';
import { indexMenu, normalize } from './menuIndex';
import type { MenuData, Product } from '../types';

const makeProduct = (
  id: string,
  categoryId: string,
  name: string,
  priceMinor: number,
  available = true,
): Product => ({
  id,
  categoryId,
  name,
  priceMinor,
  available,
  optionGroups: [],
});

const menu: MenuData = {
  mode: 'DEMO',
  brand: 'luwi',
  venue: 'Luwi',
  point: 'Salon',
  currency: 'TRY',
  locale: 'tr',
  locales: ['tr', 'en'],
  defaultLocale: 'tr',
  policy: { methods: ['PAY_LATER'], version: 'a'.repeat(32) },
  notes: true,
  categories: [
    { id: 'tatlilar', name: 'Tatlılar' },
    { id: 'soguk-kahveler', name: 'Soğuk Kahveler' },
  ],
  items: [
    makeProduct('iced-latte', 'soguk-kahveler', 'Buzlu Latte', 18000, true),
    makeProduct('cevizli-brownie', 'tatlilar', 'Cevizli Brownie', 35000, false),
  ],
};

/** Indexed access that fails the test with a clear message instead of yielding undefined. */
function at<T>(list: readonly T[], index: number): T {
  const entry = list[index];
  if (entry === undefined) throw new Error('missing entry at index ' + index);
  return entry;
}

describe('guest menu index', () => {
  it('follows the showcase fallback order and excludes unavailable featured items', () => {
    // 1. Featured available with photo (skips unavailable featured item).
    const noPhoto = makeProduct('double-espresso', 'soguk-kahveler', 'Double Espresso', 12000);
    const withPhoto = makeProduct('espresso', 'soguk-kahveler', 'Espresso', 10000);
    const unavailableFeatured = makeProduct(
      'iced-latte',
      'soguk-kahveler',
      'Buzlu Latte',
      18000,
      false,
    );
    const availableFeatured = makeProduct(
      'cevizli-brownie',
      'tatlilar',
      'Cevizli Brownie',
      35000,
      true,
    );

    const featured = indexMenu({
      ...menu,
      items: [noPhoto, withPhoto, unavailableFeatured, availableFeatured],
    });
    expect(featured.showcase).toEqual(availableFeatured);
    expect(featured.showcaseFeatured).toBe(true);
    expect(featured.select('', '').sections.flatMap((s) => s.items)).toEqual([
      availableFeatured,
      noPhoto,
      withPhoto,
      unavailableFeatured,
    ]);

    // 2. First available with photo when no featured item is available.
    const fallbackPhoto = indexMenu({
      ...menu,
      items: [noPhoto, unavailableFeatured, withPhoto],
    });
    expect(fallbackPhoto.showcase).toEqual(withPhoto);
    expect(fallbackPhoto.showcaseFeatured).toBe(false);

    // 3. First available item when no available item has a photo.
    const fallbackPlain = indexMenu({
      ...menu,
      items: [unavailableFeatured, noPhoto],
    });
    expect(fallbackPlain.showcase).toEqual(noPhoto);
    expect(fallbackPlain.showcaseFeatured).toBe(false);

    // 4. Undefined when nothing is available.
    const noneAvailable = indexMenu({
      ...menu,
      items: menu.items.map((item) => ({ ...item, available: false })),
    });
    expect(noneAvailable.showcase).toBeUndefined();
    expect(noneAvailable.showcaseFeatured).toBe(false);
  });

  it('finds products by category and by name in the menu language, ignoring case and marks', () => {
    const { select } = indexMenu(menu);
    for (const q of ['SOGUK', ' SOĞUK ', 'buzlu', 'BuZLu', 'LATTE'])
      expect(select('', normalize(q)).sections.flatMap((s) => s.items)).toEqual([
        at(menu.items, 0),
      ]);
    expect(at(select('soguk-kahveler', '').sections, 0).items).toEqual([at(menu.items, 0)]);
    expect(select('tatlilar', 'latte').sections).toEqual([]);
    // Names of another language are not searched: the English menu has its own names.
    expect(select('', normalize('iced')).sections).toEqual([]);
    const english = indexMenu({
      ...menu,
      locale: 'en',
      categories: [{ id: 'soguk-kahveler', name: 'Iced Coffees' }],
      items: [{ ...at(menu.items, 0), name: 'Iced Latte' }],
    });
    for (const q of ['İCED', 'ıced', 'iced latte'])
      expect(english.select('', normalize(q)).sections.flatMap((s) => s.items)).toHaveLength(1);
  });

  it('keeps identical product IDs isolated when switching brands', () => {
    const first = indexMenu(menu);
    const other = indexMenu({
      ...menu,
      brand: 'unknown',
      items: [{ ...at(menu.items, 0), priceMinor: 9000 }],
    });
    expect(other.theme.photoFor('iced-latte')).toBeUndefined();
    expect(other.theme.wordmark).toBeUndefined();
    expect(other.showcaseFeatured).toBe(false);
    expect(at(at(other.select('', '').sections, 0).items, 0).priceMinor).toBe(9000);
    expect(first.showcase?.priceMinor).toBe(18000);
    expect(other.categories).toEqual(menu.categories);
    // The API's section order is kept as is.
    expect(first.categories).toEqual(menu.categories);
  });
});
