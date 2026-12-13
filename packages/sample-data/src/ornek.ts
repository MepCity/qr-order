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
            { name: 'Salon', points: [{ alias: 'diger-1', label: 'Masa 1', kind: 'TABLE' }] },
          ],
        },
      ],
    },
  ],
};
