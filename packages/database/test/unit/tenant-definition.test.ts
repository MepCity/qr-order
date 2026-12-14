import { describe, expect, it } from 'vitest';
import { OPTION_LIMITS } from '@qr/domain';
import {
  checkTenantDefinition,
  type OptionGroupDefinition,
  type TenantDefinition,
} from '../../src/index.js';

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
          areas: [
            {
              name: 'Salon',
              points: [{ alias: 'masa-1', label: { tr: 'Masa 1', en: 'Table 1' }, kind: 'TABLE' }],
            },
          ],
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
                  points: [{ alias: 'masa-1', label: { en: 'M' }, kind: 'TABLE', menu: 'main' }],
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
    [
      withBranch({ areas: [{ name: 'S', points: [{ alias: 'm', label: {}, kind: 'TABLE' }] }] }),
      'point m: invalid label',
    ],
    [
      withBranch({
        areas: [{ name: 'S', points: [{ alias: 'm', label: { en: 'Table' }, kind: 'TABLE' }] }],
      }),
      'point m: label has no tr text',
    ],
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
              { alias: 'x', label: { tr: 'X' }, kind: 'BOAT' },
              { alias: 'x', label: { tr: 'Y' }, kind: 'TABLE' },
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

  describe('options', () => {
    const milk: OptionGroupDefinition = {
      id: 'sut',
      name: { tr: 'Süt', en: 'Milk' },
      min: 1,
      max: 1,
      choices: [
        { id: 'tam', name: { tr: 'Tam', en: 'Whole' } },
        // A component product other than the one offering the group (no self-reference).
        { id: 'yulaf', name: { tr: 'Yulaf', en: 'Oat' }, priceDeltaMinor: 2500, productId: 'tost' },
      ],
    };
    const withOptions = (
      groups: OptionGroupDefinition[],
      linked: string[] = ['sut'],
      overrides: NonNullable<TenantDefinition['menus'][number]['choiceOverrides']> = [],
    ): TenantDefinition => ({
      ...valid,
      products: [{ ...valid.products[0]!, optionGroups: linked }, valid.products[1]!],
      optionGroups: groups,
      menus: [{ ...valid.menus[0]!, choiceOverrides: overrides }],
    });

    it('accepts groups, product links and overrides', () => {
      expect(
        checkTenantDefinition(
          withOptions([milk], ['sut'], [{ groupId: 'sut', choiceId: 'yulaf', priceDeltaMinor: 0 }]),
        ),
      ).toEqual([]);
    });

    it.each([
      [withOptions([{ ...milk, id: 'Süt' }], ['Süt']), 'invalid id'],
      [withOptions([milk, milk]), 'option group sut: duplicate id'],
      [withOptions([{ ...milk, min: 2, max: 1 }]), 'needs 0 <= min <= max'],
      [withOptions([{ ...milk, min: 0, max: 0 }]), 'needs 0 <= min <= max'],
      [withOptions([{ ...milk, max: OPTION_LIMITS.maxSelectionsPerLine + 1 }]), '1 <= max <= 20'],
      [withOptions([{ ...milk, min: 3, max: 3 }]), 'min exceeds the number of choices'],
      [withOptions([{ ...milk, choices: [] }]), 'needs 1 to 30 choices'],
      [
        withOptions([
          {
            ...milk,
            choices: Array.from({ length: OPTION_LIMITS.maxChoicesPerGroup + 1 }, (_, i) => ({
              id: 'c' + i,
              name: { tr: 'C', en: 'C' },
            })),
          },
        ]),
        'needs 1 to 30 choices',
      ],
      [
        withOptions([{ ...milk, choices: [milk.choices[0]!, milk.choices[0]!] }]),
        'tam: duplicate id',
      ],
      [
        withOptions([{ ...milk, choices: [{ ...milk.choices[1]!, priceDeltaMinor: -1 }] }]),
        'price delta must be nonnegative',
      ],
      [
        withOptions([{ ...milk, choices: [{ ...milk.choices[1]!, productId: 'ghost' }] }]),
        'unknown product ghost',
      ],
      [
        withOptions([{ ...milk, choices: [{ ...milk.choices[1]!, productId: 'tea' }] }]),
        'option group sut has a choice containing the product itself',
      ],
      [withOptions([milk], ['sut', 'sut']), 'option group listed twice'],
      [withOptions([milk], ['ghost']), 'unknown option group ghost'],
      [
        withOptions(
          Array.from({ length: OPTION_LIMITS.maxGroupsPerProduct + 1 }, (_, i) => ({
            ...milk,
            id: 'g' + i,
          })),
          Array.from({ length: OPTION_LIMITS.maxGroupsPerProduct + 1 }, (_, i) => 'g' + i),
        ),
        'more than 10 option groups',
      ],
      [
        withOptions(
          [
            { ...milk, id: 'a', max: 2, min: 0 },
            ...Array.from({ length: 9 }, (_, i) => ({ ...milk, id: 'b' + i, max: 2, min: 0 })),
          ],
          ['a', ...Array.from({ length: 9 }, (_, i) => 'b' + i)],
        ),
        null,
      ],
      [
        withOptions([milk], ['sut'], [{ groupId: 'sut', choiceId: 'keci', available: false }]),
        'unknown choice',
      ],
      [withOptions([milk], ['sut'], [{ groupId: 'sut', choiceId: 'tam' }]), 'overrides nothing'],
      [
        withOptions(
          [milk],
          ['sut'],
          [
            { groupId: 'sut', choiceId: 'tam', available: false },
            { groupId: 'sut', choiceId: 'tam', available: true },
          ],
        ),
        'listed twice',
      ],
      [
        withOptions([milk], ['sut'], [{ groupId: 'sut', choiceId: 'tam', priceDeltaMinor: 1.5 }]),
        'price delta must be nonnegative',
      ],
      [
        withOptions([{ ...milk, choices: [{ ...milk.choices[1]!, priceDeltaMinor: 2 ** 31 }] }]),
        'price delta must be nonnegative minor units (int4)',
      ],
      [
        withOptions([
          {
            ...milk,
            choices: [
              ...milk.choices,
              { ...milk.choices[1]!, id: 'max', priceDeltaMinor: 2 ** 31 - 1 },
            ],
          },
        ]),
        null,
      ],
      [
        withOptions([
          {
            ...milk,
            choices: [
              ...milk.choices,
              { id: 'x', name: { tr: 'X', en: 'X' }, available: 'no' as unknown as boolean },
            ],
          },
        ]),
        'choice x: available must be boolean',
      ],
      [
        withOptions(
          [milk],
          ['sut'],
          [{ groupId: 'sut', choiceId: 'tam', priceDeltaMinor: 2 ** 31 }],
        ),
        'price delta must be nonnegative minor units (int4)',
      ],
      [
        withOptions(
          [milk],
          ['sut'],
          [{ groupId: 'sut', choiceId: 'tam', available: 1 as unknown as boolean }],
        ),
        'override sut/tam: available must be boolean',
      ],
      [
        withOptions([{ ...milk, choices: [milk.choices[1]!] }]),
        'a required group needs an available choice without a price delta',
      ],
      [
        withOptions([
          { ...milk, choices: [{ ...milk.choices[0]!, available: false }, milk.choices[1]!] },
        ]),
        'a required group needs an available choice without a price delta',
      ],
      [withOptions([{ ...milk, min: 0, choices: [milk.choices[1]!] }]), null],
    ] as const)('reports option issue %#', (definition, fragment) => {
      const issues = checkTenantDefinition(definition).join('\n');
      if (fragment === null) expect(issues).toBe('');
      else expect(issues).toContain(fragment);
    });

    it('caps the selections a product could need below the per-line limit', () => {
      const wide = Array.from({ length: 7 }, (_, i) => ({
        ...milk,
        id: 'g' + i,
        min: 0,
        max: 3,
        choices: [0, 1, 2].map((n) => ({ id: 'c' + n, name: { tr: 'C', en: 'C' } })),
      }));
      expect(
        checkTenantDefinition(
          withOptions(
            wide,
            wide.map((g) => g.id),
          ),
        ).join('\n'),
      ).toContain('allow more than 20 selections per line');
    });

    it('requires group and choice names in the default locale of every branch showing them', () => {
      const english = withOptions([
        { ...milk, name: { tr: 'Süt' }, choices: [{ id: 'tam', name: { tr: 'Tam' } }] },
      ]);
      const brand = english.brands[0]!;
      const definition: TenantDefinition = {
        ...english,
        products: [
          { ...english.products[0]!, name: { tr: 'Çay', en: 'Tea' } },
          { ...english.products[1]!, name: { tr: 'Tost', en: 'Toast' } },
        ],
        menus: [
          {
            ...english.menus[0]!,
            sections: english.menus[0]!.sections.map((x) => ({ ...x, name: { tr: 'x', en: 'x' } })),
          },
        ],
        brands: [
          {
            ...brand,
            branches: [{ ...brand.branches[0]!, locales: ['en', 'tr'], defaultLocale: 'en' }],
          },
        ],
      };
      expect(checkTenantDefinition(definition)).toEqual([
        'branch Merkez: option group sut has no en name',
        'branch Merkez: option choice sut/tam has no en name',
      ]);
    });
  });
});
