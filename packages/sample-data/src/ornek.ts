import type { TenantDefinition } from '@qr/database';

/** A second, unrelated tenant: keeps tenant isolation visible in the demo and the tests. */
export const ornek: TenantDefinition = {
  name: 'Örnek Kahve',
  capabilities: ['ONLINE'],
  settings: { payment: { methods: ['ONLINE'] } },
  products: [
    {
      id: 'iced-latte',
      name: { tr: 'Iced Latte', en: 'Iced Latte' },
      taxRateBp: 1000,
      station: 'BAR',
      optionGroups: ['surup-secimi'],
    },
  ],
  // ASSUMPTION: invented sample data. A group of its own, so tests can try this tenant's group
  // and choice ids against Luwi.
  optionGroups: [
    {
      id: 'surup-secimi',
      name: { tr: 'Şurup', en: 'Syrup' },
      min: 0,
      max: 1,
      choices: [
        { id: 'vanilya', name: { tr: 'Vanilya', en: 'Vanilla' }, priceDeltaMinor: 1000 },
        { id: 'karamel', name: { tr: 'Karamel', en: 'Caramel' }, priceDeltaMinor: 1000 },
      ],
    },
  ],
  menus: [
    {
      key: 'merkez',
      name: 'Merkez',
      sections: [
        {
          id: 'soguk-kahveler',
          name: { tr: 'Soğuk Kahveler', en: 'Iced Coffees' },
          items: [{ productId: 'iced-latte', priceMinor: 9000 }],
        },
      ],
    },
  ],
  brands: [
    {
      name: 'Örnek Kahve',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr', 'en'],
          defaultLocale: 'tr',
          menu: 'merkez',
          areas: [
            {
              name: 'Salon',
              points: [{ alias: 'diger-1', label: { tr: 'Masa 1', en: 'Table 1' }, kind: 'TABLE' }],
            },
          ],
        },
      ],
    },
  ],
};
