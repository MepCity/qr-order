import { describe, expect, it } from 'vitest';
import { checkTenantDefinition, type TenantDefinition } from '../../src/index.js';

const valid: TenantDefinition = {
  name: 'Test',
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] } },
  products: [
    { id: 'tea', name: { tr: 'Çay', en: 'Tea' }, taxRateBp: 1000, station: 'BAR' },
    { id: 'tost', name: { tr: 'Tost' }, taxRateBp: 1000, station: 'KITCHEN' },
  ],
  menus: [
    {
      key: 'main',
      name: 'Ana menü',
      sections: [
        { id: 'icecek', name: { tr: 'İçecek' }, items: [{ productId: 'tea', priceMinor: 5000 }] },
        { id: 'yemek', name: { tr: 'Yemek' }, items: [{ productId: 'tost', priceMinor: 9000 }] },
      ],
    },
  ],
  brands: [
    {
      name: 'Marka',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr', 'en'],
          defaultLocale: 'tr',
          menu: 'main',
          areas: [{ name: 'Salon', points: [{ alias: 'masa-1', label: 'Masa 1', kind: 'TABLE' }] }],
        },
      ],
    },
  ],
};

const withBranch = (patch: object): TenantDefinition => {
  const brand = valid.brands[0]!;
  return { ...valid, brands: [{ ...brand, branches: [{ ...brand.branches[0]!, ...patch }] }] };
};

describe('checkTenantDefinition', () => {
  it('accepts a consistent tenant', () => {
    expect(checkTenantDefinition(valid)).toEqual([]);
  });

  it('requires every name a branch shows to exist in its default locale', () => {
    const english = withBranch({ locales: ['en', 'tr'], defaultLocale: 'en' });
    expect(checkTenantDefinition(english)).toEqual([
      'branch Merkez: section icecek has no en name',
      'branch Merkez: section yemek has no en name',
      'branch Merkez: product tost has no en name',
    ]);
  });

  it('checks menus bound at area and point level too', () => {
    const brand = valid.brands[0]!;
    const { menu: _branchMenu, ...branch } = brand.branches[0]!;
    const english: TenantDefinition = {
      ...valid,
      brands: [
        {
          ...brand,
          branches: [
            {
              ...branch,
              locales: ['en'],
              defaultLocale: 'en',
              areas: [
                {
                  name: 'Salon',
                  points: [{ alias: 'masa-1', label: 'M', kind: 'TABLE', menu: 'main' }],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(checkTenantDefinition(english)).toContain('branch Merkez: product tost has no en name');
  });

  it.each([
    [withBranch({ timeZone: 'Mars/Olympus' }), 'unknown time zone'],
    [withBranch({ currency: 'XAU' }), 'unsupported currency'],
    [withBranch({ defaultLocale: 'de' }), 'default locale'],
    [withBranch({ menu: 'missing' }), 'unknown menu missing'],
    [{ ...valid, products: [...valid.products, valid.products[0]!] }, 'duplicate id'],
    [{ ...valid, products: [{ ...valid.products[0]!, taxRateBp: 10001 }] }, 'tax rate'],
    [{ ...valid, products: [{ ...valid.products[0]!, station: 'bar' }] }, 'invalid station'],
    [{ ...valid, products: [{ ...valid.products[0]!, name: {} }] }, 'invalid name'],
  ] as const)('reports %#', (definition, fragment) => {
    expect(checkTenantDefinition(definition).join('\n')).toContain(fragment);
  });

  it('rejects unknown products, duplicates, non-positive prices and point kinds', () => {
    const menu = valid.menus[0]!;
    const broken: TenantDefinition = {
      ...withBranch({
        areas: [
          {
            name: 'A',
            points: [
              { alias: 'x', label: 'X', kind: 'BOAT' },
              { alias: 'x', label: 'Y', kind: 'TABLE' },
            ],
          },
        ],
      }),
      menus: [
        {
          ...menu,
          sections: [
            {
              id: 'icecek',
              name: { tr: 'İçecek' },
              items: [
                { productId: 'tea', priceMinor: 0 },
                { productId: 'tea', priceMinor: 100 },
                { productId: 'ghost', priceMinor: 100 },
              ],
            },
          ],
        },
      ],
    };
    const issues = checkTenantDefinition(broken).join('\n');
    for (const fragment of [
      'price must be positive',
      'listed twice',
      'unknown product ghost',
      'unknown kind',
      'alias must be unique',
    ])
      expect(issues).toContain(fragment);
  });
});
