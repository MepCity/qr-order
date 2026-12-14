import type { PaymentMethod, SettingsDocument } from '@qr/domain';
import type { ProductDefinition, SectionDefinition, TenantDefinition } from '@qr/database';
import { atasehirCatalog } from './atasehir-catalog.js';
import { kadikoyProducts, kadikoySections } from './kadikoy-menu.js';
import {
  ATASEHIR_OVERRIDES,
  KADIKOY_OVERRIDES,
  LUWI_OPTION_GROUPS,
  LUWI_PRODUCT_OPTIONS,
} from './luwi-options.js';

/**
 * VAT rates are placeholders that have not been checked with the venue or an accountant:
 * 10% for food and drink served on site, 20% for merchandise.
 */
const FOOD_TAX_BP = 1000;
const MERCHANDISE_TAX_BP = 2000;

const BAR_SECTIONS = new Set([
  'sicak-kahveler',
  'soguk-kahveler',
  'caylar',
  'milkshakeler',
  'frozenlar',
  'mesrubatlar',
]);

/** Section order of the Ataşehir menu as guests saw it before menus were stored per branch. */
const ATASEHIR_SECTION_ORDER = [
  'sicak-kahveler',
  'soguk-kahveler',
  'tatlilar',
  'kampanyalar',
  'kahvalti',
  'baslangiclar',
  'salatalar',
  'pizzalar',
  'burgerler',
  'tavuk-yemekleri',
  'et-yemekleri',
  'makarna-hamur',
  'balik-yemekleri',
  'pide-lahmacun',
  'tostlar',
  'atistirmalik',
  'caylar',
  'milkshakeler',
  'frozenlar',
  'mesrubatlar',
] as const;

const KADIKOY_KITCHEN = new Set(['tatlilar', 'sandvicler']);

/** The option groups of a product (luwi-options.ts), omitted when it has none. */
const optionsOf = (id: string) => {
  const groups = LUWI_PRODUCT_OPTIONS.get(id);
  return groups ? { optionGroups: groups } : {};
};

function luwiProducts(): ProductDefinition[] {
  const products: ProductDefinition[] = atasehirCatalog.items.map((item) => ({
    id: item.id,
    name: { tr: item.name, en: item.nameEn },
    taxRateBp: FOOD_TAX_BP,
    station: BAR_SECTIONS.has(item.categoryId) ? 'BAR' : 'KITCHEN',
    ...optionsOf(item.id),
  }));
  const sectionOf = new Map(
    kadikoySections.flatMap((section) => section.items.map(([id]) => [id, section.id] as const)),
  );
  for (const product of kadikoyProducts) {
    const section = sectionOf.get(product.id) ?? '';
    products.push({
      id: product.id,
      name: product.name,
      taxRateBp: product.merchandise ? MERCHANDISE_TAX_BP : FOOD_TAX_BP,
      station: product.merchandise ? 'COUNTER' : KADIKOY_KITCHEN.has(section) ? 'KITCHEN' : 'BAR',
      ...optionsOf(product.id),
    });
  }
  return products;
}

function atasehirSections(): SectionDefinition[] {
  return ATASEHIR_SECTION_ORDER.map((id) => {
    const category = atasehirCatalog.categories.find((c) => c.id === id);
    if (!category) throw new Error('Unknown Ataşehir category ' + id);
    return {
      id,
      name: { tr: category.name, en: category.nameEn },
      items: atasehirCatalog.items
        .filter((item) => item.categoryId === id)
        .map((item) => ({ productId: item.id, priceMinor: item.priceMinor })),
    };
  });
}

function kadikoyMenuSections(): SectionDefinition[] {
  return kadikoySections.map((section) => ({
    id: section.id,
    name: section.name,
    items: section.items.map(([productId, lira]) => ({ productId, priceMinor: lira * 100 })),
  }));
}

const methods = (...list: PaymentMethod[]): SettingsDocument => ({ payment: { methods: list } });

/**
 * Café tables open their visit with the first scan and close it after 45 quiet minutes; hotel
 * rooms are opened by staff at check-in (STAFF until verified stays exist, stage H).
 */
const AUTO_TABLES = { mode: 'AUTO', idleMinutes: 45 } as const;

const branch = {
  currency: 'TRY',
  timeZone: 'Europe/Istanbul',
  locales: ['tr', 'en'],
  defaultLocale: 'tr',
  // Drinks go to the bar; kitchen and counter items to the default station (Mutfak).
  stations: [{ name: 'Bar', routingKeys: ['BAR'] }],
} as const;

export const luwi: TenantDefinition = {
  name: 'Luwi House Coffee',
  capabilities: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'],
  // Staff confirm every pay-later order before it reaches the stations (docs/operasyon.md).
  settings: {
    ...methods('ONLINE', 'PAY_LATER', 'ROOM_CHARGE'),
    visit: AUTO_TABLES,
    ordering: { staffApproval: true },
    // Tables may call a waiter or ask for the bill; hotel rooms (Otel) turn it off.
    service: { callWaiter: true },
  },
  products: luwiProducts(),
  optionGroups: LUWI_OPTION_GROUPS,
  menus: [
    {
      key: 'atasehir',
      name: 'Ataşehir',
      sections: atasehirSections(),
      choiceOverrides: ATASEHIR_OVERRIDES,
    },
    {
      key: 'kadikoy',
      name: 'Kadıköy',
      sections: kadikoyMenuSections(),
      choiceOverrides: KADIKOY_OVERRIDES,
    },
  ],
  brands: [
    {
      name: 'Luwi House Coffee',
      theme: 'luwi',
      branches: [
        {
          name: 'Ataşehir',
          ...branch,
          menu: 'atasehir',
          areas: [
            {
              name: 'Salon',
              settings: { payment: { methods: ['PAY_LATER'], online: true } },
              points: [
                {
                  alias: 'salon-12',
                  label: { tr: 'Salon • Masa 12', en: 'Indoor • Table 12' },
                  kind: 'TABLE',
                },
              ],
            },
            {
              name: 'Bahçe',
              settings: { payment: { methods: ['ONLINE'], online: true } },
              points: [
                {
                  alias: 'bahce-7',
                  label: { tr: 'Bahçe • Masa 7', en: 'Garden • Table 7' },
                  kind: 'TABLE',
                },
              ],
            },
            {
              // Rooms of the Livinton Hotel above the branch.
              name: 'Otel',
              settings: {
                ...methods('ONLINE', 'ROOM_CHARGE'),
                visit: { mode: 'STAFF' },
                service: { callWaiter: false },
              },
              points: [
                { alias: 'oda-204', label: { tr: 'Oda 204', en: 'Room 204' }, kind: 'ROOM' },
              ],
            },
          ],
        },
        {
          name: 'Kadıköy',
          ...branch,
          menu: 'kadikoy',
          areas: [
            {
              name: 'Salon',
              settings: { payment: { methods: ['PAY_LATER'], online: true } },
              points: [
                { alias: 'kadikoy-5', label: { tr: 'Masa 5', en: 'Table 5' }, kind: 'TABLE' },
              ],
            },
          ],
        },
      ],
    },
  ],
};
