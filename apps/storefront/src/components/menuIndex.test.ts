import { describe, expect, it } from 'vitest';
import { indexMenu, normalize } from './menuIndex';
import type { MenuData } from '../types';
const menu: MenuData = {
  mode: 'DEMO',
  brand: 'luwi',
  venue: 'Luwi',
  point: 'Salon',
  currency: 'TRY',
  policy: { methods: ['PAY_LATER'], version: 'a'.repeat(32) },
  notes: true,
  categories: [
    { id: 'tatlilar', name: 'Tatlılar', nameEn: 'Desserts' },
    { id: 'soguk-kahveler', name: 'Soğuk Kahveler', nameEn: 'Iced Coffees' },
  ],
  items: [
    {
      id: 'iced-latte',
      categoryId: 'soguk-kahveler',
      name: 'Buzlu Latte',
      nameEn: 'Iced Latte',
      priceMinor: 18000,
      available: true,
      optionGroups: [],
    },
    {
      id: 'cevizli-brownie',
      categoryId: 'tatlilar',
      name: 'Cevizli Brownie',
      nameEn: 'Walnut Brownie',
      priceMinor: 35000,
      available: false,
      optionGroups: [],
    },
  ],
};
/** Indexed access that fails the test with a clear message instead of yielding undefined. */
function at<T>(list: readonly T[], index: number): T {
  const entry = list[index];
  if (entry === undefined) throw new Error('missing entry at index ' + index);
  return entry;
}
describe('guest menu index', () => {
  it('displays each product once and keeps unavailable items out of the selection', () => {
    const { featured, sections } = indexMenu(menu).select('', '');
    expect(featured).toEqual([at(menu.items, 0)]);
    expect(sections.flatMap((s) => s.items)).toEqual([menu.items[1]]);
  });
  it('finds featured products in the category and in both languages', () => {
    const { select } = indexMenu(menu);
    for (const q of ['SOGUK', ' SOĞUK ', 'ıced', 'BuZLu', 'İCED'])
      expect(select('', normalize(q)).sections.flatMap((s) => s.items)).toEqual([
        at(menu.items, 0),
      ]);
    expect(at(select('soguk-kahveler', '').sections, 0).items).toEqual([at(menu.items, 0)]);
    expect(select('tatlilar', 'latte').sections).toEqual([]);
  });
  it('keeps identical product IDs isolated when switching brands', () => {
    const first = indexMenu(menu);
    const other = indexMenu({
      ...menu,
      brand: 'unknown',
      items: [{ ...at(menu.items, 0), priceMinor: 9000 }],
    });
    expect(other.theme.photoFor('iced-latte')).toBeUndefined();
    expect(other.theme.cover).toBeUndefined();
    expect(other.theme.wordmark).toBeUndefined();
    expect(at(at(other.select('', '').sections, 0).items, 0).priceMinor).toBe(9000);
    expect(at(first.select('', '').featured, 0).priceMinor).toBe(18000);
    expect(other.categories).toEqual(menu.categories);
    // The API's section order is kept as is.
    expect(first.categories).toEqual(menu.categories);
  });
});
