import { randomUUID } from 'node:crypto';
import { hashQrToken, type OptionGroupDefinition } from '@qr/database';
import { OPTION_LIMITS } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  client,
  fixture,
  owned,
  seed,
  sha,
  tenantOf,
  tokenOf,
  useApi,
  withRuntime,
  type Fixture,
} from './support.js';

const api = useApi();
const { request, guest, menu, submit, cartFor } = client(api);
const [cafe, kadikoy, other] = ['salon-12', 'kadikoy-5', 'diger-1'].map(tokenOf) as [
  string,
  string,
  string,
];

interface Choice {
  id: string;
  name: string;
  priceDeltaMinor: number;
  available: boolean;
}
interface Group {
  id: string;
  name: string;
  min: number;
  max: number;
  choices: Choice[];
}
interface Item {
  id: string;
  priceMinor: number;
  available: boolean;
  optionGroups: Group[];
}
const itemOf = async (token: string, id: string, query = ''): Promise<Item> => {
  const m = await menu(token, query);
  const item = m.sections.flatMap((s: { items: Item[] }) => s.items).find((i: Item) => i.id === id);
  if (!item) throw new Error('menu has no ' + id);
  return item;
};
type Selection = { groupId: string; choiceIds: string[] };
const pick = (groupId: string, ...choiceIds: string[]): Selection => ({ groupId, choiceIds });

/** A basket of one line at `token`, with the point's current settings version. */
async function order(
  token: string,
  productId: string,
  expectedUnitMinor: number,
  selections: Selection[] = [],
  quantity = 1,
) {
  const base = await cartFor(token, 'PAY_LATER', productId);
  return { ...base, items: [{ productId, expectedUnitMinor, quantity, selections }] };
}

// A private tenant: a burger with a required doneness and optional removals, a coffee with an
// optional milk choice, a set menu whose drink choice points at drink cards of the bar.
const doneness: OptionGroupDefinition = {
  id: 'pisirme',
  name: { tr: 'Pişirme', en: 'Doneness' },
  min: 1,
  max: 1,
  choices: [
    { id: 'az', name: { tr: 'Az', en: 'Rare' } },
    { id: 'iyi', name: { tr: 'İyi', en: 'Well done' } },
  ],
};
const removals: OptionGroupDefinition = {
  id: 'cikar',
  name: { tr: 'Çıkar' },
  min: 0,
  max: 2,
  choices: [
    { id: 'sogan', name: { tr: 'Soğansız' } },
    { id: 'tursu', name: { tr: 'Turşusuz' } },
    { id: 'domates', name: { tr: 'Domatessiz' } },
  ],
};
const milk: OptionGroupDefinition = {
  id: 'sut',
  name: { tr: 'Süt' },
  min: 0,
  max: 1,
  choices: [
    { id: 'yulaf', name: { tr: 'Yulaf sütü' }, priceDeltaMinor: 2500 },
    { id: 'badem', name: { tr: 'Badem sütü' }, priceDeltaMinor: 3000 },
  ],
};
const drink: OptionGroupDefinition = {
  id: 'icecek',
  name: { tr: 'İçecek' },
  min: 1,
  max: 1,
  choices: [
    { id: 'kola', name: { tr: 'Kola' }, productId: 'kola' },
    { id: 'limonata', name: { tr: 'Limonata' }, productId: 'limonata', priceDeltaMinor: 3000 },
  ],
};
const optioned = (extra: Parameters<typeof fixture>[1] = {}): Promise<Fixture> =>
  fixture(api, {
    products: [
      {
        id: 'burger',
        price: 30000,
        station: 'KITCHEN',
        optionGroups: ['pisirme', 'cikar'],
      },
      { id: 'latte', price: 18000, optionGroups: ['sut'] },
      { id: 'menu', price: 40000, station: 'KITCHEN', taxRateBp: 1000, optionGroups: ['icecek'] },
    ],
    cards: [
      { id: 'kola', station: 'BAR' },
      { id: 'limonata', station: 'BAR' },
    ],
    optionGroups: [doneness, removals, milk, drink],
    ...extra,
  });

describe('menu options', () => {
  it('lists each product’s groups with menu overrides applied, in the requested locale', async () => {
    const latte = await itemOf(cafe, 'latte');
    expect(latte.available).toBe(true);
    expect(latte.optionGroups.map((g) => [g.id, g.min, g.max])).toEqual([
      ['sut-secimi', 0, 1],
      ['ek-shot', 0, 1],
    ]);
    expect(latte.optionGroups[0]).toEqual({
      id: 'sut-secimi',
      name: 'Süt seçimi',
      min: 0,
      max: 1,
      choices: [
        { id: 'laktozsuz', name: 'Laktozsuz süt', priceDeltaMinor: 0, available: true },
        { id: 'yulaf', name: 'Yulaf sütü', priceDeltaMinor: 5000, available: true },
        // Ataşehir has run out of almond milk: visible, not selectable.
        { id: 'badem', name: 'Badem sütü', priceDeltaMinor: 5000, available: false },
        { id: 'soya', name: 'Soya sütü', priceDeltaMinor: 5000, available: true },
      ],
    });
    expect((await itemOf(cafe, 'latte', '?locale=en')).optionGroups[0]?.choices[1]?.name).toBe(
      'Oat milk',
    );
    expect((await itemOf(cafe, 'espresso')).optionGroups).toEqual([]);
    const burger = await itemOf(cafe, 'klasik-burger');
    expect(burger.optionGroups.map((g) => [g.id, g.min])).toEqual([
      ['pisirme-derecesi', 1],
      ['cikarilacak-malzeme', 0],
    ]);
    const set = await itemOf(cafe, 'burger-cesitleri-icecek');
    expect(set).toMatchObject({ available: true, priceMinor: 44000 });
    expect(set.optionGroups.map((g) => g.id)).toEqual(['set-burger', 'set-icecek']);
  });

  it('applies one menu’s override to that menu only', async () => {
    const at = (await itemOf(cafe, 'latte')).optionGroups[0]!.choices;
    const kd = (await itemOf(kadikoy, 'latte')).optionGroups[0]!.choices;
    const byId = (choices: Choice[], id: string) => choices.find((c) => c.id === id);
    expect(byId(at, 'yulaf')).toMatchObject({ priceDeltaMinor: 5000, available: true });
    expect(byId(kd, 'yulaf')).toMatchObject({ priceDeltaMinor: 6000, available: true });
    expect(byId(at, 'badem')).toMatchObject({ available: false });
    expect(byId(kd, 'badem')).toMatchObject({ priceDeltaMinor: 6000, available: true });

    // Orders are charged at each menu's delta.
    const oat = [pick('sut-secimi', 'yulaf')];
    const a = await submit(cafe, await guest(cafe), await order(cafe, 'latte', 23000, oat));
    expect(a).toMatchObject({ status: 201, data: { totalMinor: 23000 } });
    const k = await submit(
      kadikoy,
      await guest(kadikoy),
      await order(kadikoy, 'latte', 28000, oat),
    );
    expect(k).toMatchObject({ status: 201, data: { totalMinor: 28000 } });
    const almond = [pick('sut-secimi', 'badem')];
    expect(
      (await submit(kadikoy, await guest(kadikoy), await order(kadikoy, 'latte', 28000, almond)))
        .status,
    ).toBe(201);
    const refused = await submit(
      cafe,
      await guest(cafe),
      await order(cafe, 'latte', 23000, almond),
    );
    expect(refused.data).toEqual({
      statusCode: 422,
      message: 'INVALID_SELECTION',
      details: {
        items: [
          {
            index: 0,
            productId: 'latte',
            groupId: 'sut-secimi',
            reason: 'CHOICE_UNAVAILABLE',
            choiceIds: ['badem'],
          },
        ],
      },
    });
  });

  it('hides archived groups and choices and marks a product without a required choice on sale', async () => {
    const v = await optioned();
    const item = (id: string) => itemOf(v.token, id);
    expect((await item('burger')).optionGroups.map((g) => g.id)).toEqual(['pisirme', 'cikar']);
    await owned(api, v.tenant, "UPDATE option_choices SET archived_at = now() WHERE id = 'tursu'");
    expect((await item('burger')).optionGroups[1]?.choices.map((c) => c.id)).toEqual([
      'sogan',
      'domates',
    ]);
    // An optional group whose choices are all archived disappears.
    await owned(
      api,
      v.tenant,
      "UPDATE option_choices SET archived_at = now() WHERE group_id = 'cikar'",
    );
    expect((await item('burger')).optionGroups.map((g) => g.id)).toEqual(['pisirme']);
    // A required group with nothing on sale makes the product not orderable, not the menu fail.
    await owned(
      api,
      v.tenant,
      "UPDATE option_choices SET available = false WHERE group_id = 'pisirme'",
    );
    const soldOut = await item('burger');
    expect(soldOut.available).toBe(false);
    expect(soldOut.optionGroups[0]?.choices.map((c) => c.available)).toEqual([false, false]);
    const g = await guest(v.token);
    const r = await submit(
      v.token,
      g,
      await order(v.token, 'burger', 30000, [pick('pisirme', 'az')]),
    );
    expect(r.data).toEqual({
      statusCode: 409,
      message: 'ITEM_UNAVAILABLE',
      details: { items: [{ index: 0, productId: 'burger', reason: 'ITEM_UNAVAILABLE' }] },
    });
    // An archived group is gone: the burger is orderable again, without it.
    await owned(api, v.tenant, "UPDATE option_groups SET archived_at = now() WHERE id = 'pisirme'");
    expect(await item('burger')).toMatchObject({ available: true, optionGroups: [] });
    const stale = await submit(
      v.token,
      g,
      await order(v.token, 'burger', 30000, [pick('pisirme', 'az')]),
    );
    expect(stale.data.details.items).toEqual([
      { index: 0, productId: 'burger', groupId: 'pisirme', reason: 'UNKNOWN_GROUP' },
    ]);
    expect((await submit(v.token, g, await order(v.token, 'burger', 30000))).status).toBe(201);
  });

  it('marks a choice whose component product is archived as unavailable', async () => {
    const v = await optioned();
    await owned(api, v.tenant, "UPDATE products SET archived_at = now() WHERE id = 'kola'");
    expect((await itemOf(v.token, 'menu')).optionGroups[0]?.choices).toEqual([
      { id: 'kola', name: 'Kola', priceDeltaMinor: 0, available: false },
      { id: 'limonata', name: 'Limonata', priceDeltaMinor: 3000, available: true },
    ]);
    // An order is checked against the same rule.
    const g = await guest(v.token);
    expect(
      (await submit(v.token, g, await order(v.token, 'menu', 40000, [pick('icecek', 'kola')])))
        .data,
    ).toEqual({
      statusCode: 422,
      message: 'INVALID_SELECTION',
      details: {
        items: [
          {
            index: 0,
            productId: 'menu',
            groupId: 'icecek',
            reason: 'CHOICE_UNAVAILABLE',
            choiceIds: ['kola'],
          },
        ],
      },
    });
    const lemonade = await submit(
      v.token,
      g,
      await order(v.token, 'menu', 43000, [pick('icecek', 'limonata')]),
    );
    expect(lemonade).toMatchObject({ status: 201, data: { totalMinor: 43000 } });
  });

  it('marks a product unavailable when every choice of a required group is archived', async () => {
    const v = await optioned();
    await owned(
      api,
      v.tenant,
      "UPDATE option_choices SET archived_at = now() WHERE group_id = 'pisirme'",
    );
    const burger = await itemOf(v.token, 'burger');
    expect(burger.available).toBe(false);
    // The required group stays, empty; the optional one is unaffected.
    expect(burger.optionGroups.map((g) => [g.id, g.choices.length])).toEqual([
      ['pisirme', 0],
      ['cikar', 3],
    ]);
    const g = await guest(v.token);
    for (const selections of [[], [pick('pisirme', 'az')]])
      expect(
        (await submit(v.token, g, await order(v.token, 'burger', 30000, selections))).data,
      ).toEqual({
        statusCode: 409,
        message: 'ITEM_UNAVAILABLE',
        details: { items: [{ index: 0, productId: 'burger', reason: 'ITEM_UNAVAILABLE' }] },
      });
  });
});

describe('ordering with options', () => {
  it('refuses a required group without a selection and records a complete one (criterion 1)', async () => {
    const g = await guest(cafe);
    const bare = await submit(cafe, g, await order(cafe, 'klasik-burger', 37000));
    expect(bare.status).toBe(422);
    expect(bare.data).toEqual({
      statusCode: 422,
      message: 'INVALID_SELECTION',
      details: {
        items: [
          {
            index: 0,
            productId: 'klasik-burger',
            groupId: 'pisirme-derecesi',
            reason: 'MIN_NOT_MET',
          },
        ],
      },
    });
    const selections = [
      pick('cikarilacak-malzeme', 'tursu', 'sogan'),
      pick('pisirme-derecesi', 'orta'),
    ];
    const r = await submit(cafe, g, await order(cafe, 'klasik-burger', 37000, selections, 2));
    expect(r.status).toBe(201);
    expect(r.data.totalMinor).toBe(74000);
    expect(r.data.items).toEqual([
      {
        productId: 'klasik-burger',
        name: 'Klasik Burger',
        quantity: 2,
        unitMinor: 37000,
        note: '',
        // Group order, then choice order, whatever order the guest sent.
        selections: [
          {
            groupId: 'pisirme-derecesi',
            choiceId: 'orta',
            groupName: 'Pişirme derecesi',
            choiceName: 'Orta pişmiş',
            priceDeltaMinor: 0,
          },
          {
            groupId: 'cikarilacak-malzeme',
            choiceId: 'sogan',
            groupName: 'Çıkarılacak malzeme',
            choiceName: 'Soğansız',
            priceDeltaMinor: 0,
          },
          {
            groupId: 'cikarilacak-malzeme',
            choiceId: 'tursu',
            groupName: 'Çıkarılacak malzeme',
            choiceName: 'Turşusuz',
            priceDeltaMinor: 0,
          },
        ],
      },
    ]);
    const coffee = await submit(
      cafe,
      g,
      await order(cafe, 'latte', 18000 + 5000 + 6000, [
        pick('ek-shot', 'cift'),
        pick('sut-secimi', 'soya'),
      ]),
    );
    expect(coffee.status).toBe(201);
    const { rows } = await owned(
      api,
      tenantOf('salon-12'),
      `SELECT l.base_minor, l.unit_minor, l.tax_rate_bp, l.station,
              (SELECT json_agg(json_build_object('group', s.group_id, 'choice', s.choice_id,
                 'delta', s.price_delta_minor, 'product', s.product_id, 'station', s.station)
                 ORDER BY s.position)
               FROM line_selections s WHERE s.round_id = l.round_id AND s.line_position = l.position) AS selections
       FROM lines l WHERE l.round_id = $1`,
      [coffee.data.id],
    );
    expect(rows).toEqual([
      {
        base_minor: 18000,
        unit_minor: 29000,
        tax_rate_bp: 1000,
        station: 'BAR',
        selections: [
          { group: 'sut-secimi', choice: 'soya', delta: 5000, product: null, station: null },
          { group: 'ek-shot', choice: 'cift', delta: 6000, product: null, station: null },
        ],
      },
    ]);
    expect(coffee.data.items[0].selections).toEqual([
      {
        groupId: 'sut-secimi',
        choiceId: 'soya',
        groupName: 'Süt seçimi',
        choiceName: 'Soya sütü',
        priceDeltaMinor: 5000,
      },
      {
        groupId: 'ek-shot',
        choiceId: 'cift',
        groupName: 'Ek shot',
        choiceName: 'Çift shot',
        priceDeltaMinor: 6000,
      },
    ]);
  });

  it('opens the former unconfigured bundles and routes their components (criteria 7 and 8)', async () => {
    const g = await guest(cafe);
    for (const id of [
      'cajun-tavuk-icecek',
      'karisik-pizza-icecek',
      'kusbasi-kasarli-pide-icecek',
      '2-lahmacun-icecek-sutlac',
    ]) {
      const item = await itemOf(cafe, id);
      expect(item.available).toBe(true);
      const r = await submit(
        cafe,
        g,
        await order(cafe, id, item.priceMinor, [pick('set-icecek', 'kola')]),
      );
      expect({ id, status: r.status }).toEqual({ id, status: 201 });
    }
    const r = await submit(
      cafe,
      g,
      await order(cafe, 'burger-cesitleri-icecek', 44000 + 2000 + 3000, [
        pick('set-icecek', 'limonata'),
        pick('set-burger', 'meksikan'),
      ]),
    );
    expect(r.status).toBe(201);
    expect(r.data.items[0].selections).toEqual([
      {
        groupId: 'set-burger',
        choiceId: 'meksikan',
        groupName: 'Burger seçimi',
        choiceName: 'Meksikan Burger',
        priceDeltaMinor: 2000,
      },
      {
        groupId: 'set-icecek',
        choiceId: 'limonata',
        groupName: 'İçecek seçimi',
        choiceName: 'Ev Yapımı Limonata',
        priceDeltaMinor: 3000,
      },
    ]);
    const { rows } = await owned(
      api,
      tenantOf('salon-12'),
      `SELECT l.station AS line_station, l.tax_rate_bp, s.product_id, s.station
       FROM lines l JOIN line_selections s ON (s.round_id, s.line_position) = (l.round_id, l.position)
       WHERE l.round_id = $1 ORDER BY s.position`,
      [r.data.id],
    );
    expect(rows).toEqual([
      {
        line_station: 'KITCHEN',
        tax_rate_bp: 1000,
        product_id: 'meksikan-burger',
        station: 'KITCHEN',
      },
      {
        line_station: 'KITCHEN',
        tax_rate_bp: 1000,
        product_id: 'ev-yapimi-limonata',
        station: 'BAR',
      },
    ]);
  });

  it('replays the same selections in any order and refuses different ones (criterion 2)', async () => {
    const g = await guest(cafe);
    const key = randomUUID();
    const body = await order(cafe, 'klasik-burger', 37000, [
      pick('pisirme-derecesi', 'az'),
      pick('cikarilacak-malzeme', 'sogan', 'domates'),
    ]);
    const first = await submit(cafe, g, body, key);
    expect(first.status).toBe(201);
    const reordered = {
      ...body,
      items: [
        {
          ...body.items[0]!,
          selections: [
            pick('cikarilacak-malzeme', 'domates', 'sogan'),
            pick('pisirme-derecesi', 'az'),
          ],
        },
      ],
    };
    expect(await submit(cafe, g, reordered, key)).toMatchObject({ status: 201, data: first.data });
    const different = {
      ...body,
      items: [{ ...body.items[0]!, selections: [pick('pisirme-derecesi', 'iyi')] }],
    };
    expect((await submit(cafe, g, different, key)).data).toEqual({
      statusCode: 409,
      message: 'REQUEST_KEY_REUSED',
    });
    const { rows } = await owned(
      api,
      tenantOf('salon-12'),
      'SELECT fingerprint FROM rounds WHERE id = $1',
      [first.data.id],
    );
    expect(rows[0].fingerprint).toMatch(/^v4:/);
  });

  it('keeps one product with different selections on separate lines', async () => {
    const v = await optioned();
    const base = await cartFor(v.token, 'PAY_LATER', 'latte');
    const r = await submit(v.token, await guest(v.token), {
      ...base,
      items: [
        {
          productId: 'latte',
          expectedUnitMinor: 20500,
          quantity: 2,
          selections: [pick('sut', 'yulaf')],
        },
        { productId: 'latte', expectedUnitMinor: 18000, quantity: 1 },
        {
          productId: 'latte',
          expectedUnitMinor: 21000,
          quantity: 1,
          selections: [pick('sut', 'badem')],
        },
        {
          productId: 'burger',
          expectedUnitMinor: 30000,
          quantity: 1,
          selections: [pick('cikar', 'tursu', 'sogan'), pick('pisirme', 'iyi')],
        },
        {
          productId: 'menu',
          expectedUnitMinor: 43000,
          quantity: 3,
          selections: [pick('icecek', 'limonata')],
        },
      ],
    });
    expect(r.status).toBe(201);
    expect(r.data.totalMinor).toBe(2 * 20500 + 18000 + 21000 + 30000 + 3 * 43000);
    expect(r.data.items.map((i: { unitMinor: number }) => i.unitMinor)).toEqual([
      20500, 18000, 21000, 30000, 43000,
    ]);
    expect(r.data.items[1].selections).toEqual([]);
    // Every stored line: unit price = base price + the deltas of its stored selections.
    const { rows } = await owned(
      api,
      v.tenant,
      `SELECT l.position, l.base_minor, l.unit_minor,
              l.base_minor + coalesce(sum(s.price_delta_minor), 0)::int AS computed,
              count(s.position)::int AS selections
       FROM lines l
       LEFT JOIN line_selections s ON (s.tenant_id, s.round_id, s.line_position) = (l.tenant_id, l.round_id, l.position)
       WHERE l.round_id = $1 GROUP BY l.position, l.base_minor, l.unit_minor ORDER BY l.position`,
      [r.data.id],
    );
    expect(rows).toEqual([
      { position: 0, base_minor: 18000, unit_minor: 20500, computed: 20500, selections: 1 },
      { position: 1, base_minor: 18000, unit_minor: 18000, computed: 18000, selections: 0 },
      { position: 2, base_minor: 18000, unit_minor: 21000, computed: 21000, selections: 1 },
      { position: 3, base_minor: 30000, unit_minor: 30000, computed: 30000, selections: 3 },
      { position: 4, base_minor: 40000, unit_minor: 43000, computed: 43000, selections: 1 },
    ]);
  });

  it('answers PRICE_CHANGED for a new delta and INVALID_SELECTION once off sale (criterion 3)', async () => {
    const v = await optioned();
    const g = await guest(v.token);
    const oat = [pick('sut', 'yulaf')];
    const body = await order(v.token, 'latte', 20500, oat);
    await owned(
      api,
      v.tenant,
      "UPDATE option_choices SET price_delta_minor = 3500 WHERE id = 'yulaf'",
    );
    const stale = await submit(v.token, g, body);
    expect(stale.data).toEqual({
      statusCode: 409,
      message: 'PRICE_CHANGED',
      details: {
        items: [{ index: 0, productId: 'latte', reason: 'PRICE_CHANGED', currentUnitMinor: 21500 }],
      },
    });
    // The same product without the option keeps its price.
    expect((await submit(v.token, g, await order(v.token, 'latte', 18000))).status).toBe(201);
    // A menu override is the price the guest confirms.
    await owned(
      api,
      v.tenant,
      "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, price_delta_minor) VALUES ($1, $2, 'sut', 'yulaf', 1000)",
      [v.tenant, v.menuId],
    );
    expect((await submit(v.token, g, body)).data.details.items[0].currentUnitMinor).toBe(19000);
    expect((await itemOf(v.token, 'latte')).optionGroups[0]?.choices[0]?.priceDeltaMinor).toBe(
      1000,
    );
    expect(
      (
        await submit(v.token, g, {
          ...body,
          items: [{ ...body.items[0]!, expectedUnitMinor: 19000 }],
        })
      ).status,
    ).toBe(201);
    // Off sale through the menu override, then through the choice itself.
    await owned(
      api,
      v.tenant,
      "UPDATE menu_choice_overrides SET available = false WHERE choice_id = 'yulaf'",
    );
    const unavailable = {
      statusCode: 422,
      message: 'INVALID_SELECTION',
      details: {
        items: [
          {
            index: 0,
            productId: 'latte',
            groupId: 'sut',
            reason: 'CHOICE_UNAVAILABLE',
            choiceIds: ['yulaf'],
          },
        ],
      },
    };
    expect((await submit(v.token, g, body)).data).toEqual(unavailable);
    await owned(api, v.tenant, 'DELETE FROM menu_choice_overrides');
    await owned(api, v.tenant, "UPDATE option_choices SET available = false WHERE id = 'yulaf'");
    expect((await submit(v.token, g, body)).data).toEqual(unavailable);
    // An override can put it back on sale for this menu.
    await owned(
      api,
      v.tenant,
      "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, available) VALUES ($1, $2, 'sut', 'yulaf', true)",
      [v.tenant, v.menuId],
    );
    expect(
      (
        await submit(v.token, g, {
          ...body,
          items: [{ ...body.items[0]!, expectedUnitMinor: 21500 }],
        })
      ).status,
    ).toBe(201);
  });

  it('keeps recorded lines when a choice is renamed, repriced or archived (criterion 5)', async () => {
    const v = await optioned();
    const g = await guest(v.token);
    const r = await submit(
      v.token,
      g,
      await order(v.token, 'menu', 43000, [pick('icecek', 'limonata')]),
    );
    expect(r.status).toBe(201);
    await owned(
      api,
      v.tenant,
      `UPDATE option_choices SET name = '{"tr":"Ev limonatası"}', price_delta_minor = 9000 WHERE id = 'limonata'`,
    );
    await owned(
      api,
      v.tenant,
      `UPDATE option_groups SET name = '{"tr":"Meşrubat"}' WHERE id = 'icecek'`,
    );
    await owned(api, v.tenant, "UPDATE products SET station = 'KIOSK' WHERE id = 'limonata'");
    await owned(
      api,
      v.tenant,
      "UPDATE option_choices SET archived_at = now() WHERE id = 'limonata'",
    );
    const { data: receipt } = await request(v.token, 'orders/' + r.data.id, 'GET', g);
    expect(receipt).toEqual(r.data);
    expect(receipt.items[0].selections).toEqual([
      {
        groupId: 'icecek',
        choiceId: 'limonata',
        groupName: 'İçecek',
        choiceName: 'Limonata',
        priceDeltaMinor: 3000,
      },
    ]);
    const { rows } = await owned(
      api,
      v.tenant,
      'SELECT price_delta_minor, station FROM line_selections WHERE round_id = $1',
      [r.data.id],
    );
    expect(rows).toEqual([{ price_delta_minor: 3000, station: 'BAR' }]);
  });

  it('reports every selection problem of every line', async () => {
    const v = await optioned();
    const g = await guest(v.token);
    const base = await cartFor(v.token, 'PAY_LATER', 'burger');
    const line = (productId: string, selections: Selection[]) => ({
      productId,
      expectedUnitMinor: 1,
      quantity: 1,
      selections,
    });
    const r = await submit(v.token, g, {
      ...base,
      items: [
        line('burger', [pick('pisirme', 'az'), pick('pisirme', 'iyi')]),
        line('burger', [pick('pisirme', 'yok')]),
        line('burger', [pick('pisirme', 'az'), pick('cikar', 'sogan', 'tursu', 'domates')]),
        line('burger', [pick('pisirme', 'az', 'az')]),
        line('burger', []),
        line('latte', [pick('pisirme', 'az')]),
        line('menu', [pick('icecek', 'kola', 'limonata')]),
      ],
    });
    expect(r.status).toBe(422);
    expect(r.data).toEqual({
      statusCode: 422,
      message: 'INVALID_SELECTION',
      details: {
        items: [
          { index: 0, productId: 'burger', groupId: 'pisirme', reason: 'DUPLICATE' },
          {
            index: 1,
            productId: 'burger',
            groupId: 'pisirme',
            reason: 'UNKNOWN_CHOICE',
            choiceIds: ['yok'],
          },
          { index: 2, productId: 'burger', groupId: 'cikar', reason: 'MAX_EXCEEDED' },
          { index: 3, productId: 'burger', groupId: 'pisirme', reason: 'DUPLICATE' },
          { index: 4, productId: 'burger', groupId: 'pisirme', reason: 'MIN_NOT_MET' },
          { index: 5, productId: 'latte', groupId: 'pisirme', reason: 'UNKNOWN_GROUP' },
          { index: 6, productId: 'menu', groupId: 'icecek', reason: 'MAX_EXCEEDED' },
        ],
      },
    });
    expect((await owned(api, v.tenant, 'SELECT 1 FROM rounds')).rowCount).toBe(0);
  });

  it('bounds selections per line and groups per line at the schema (400)', async () => {
    const v = await optioned();
    const g = await guest(v.token);
    const many = (n: number) => Array.from({ length: n }, (_, i) => 'c' + i);
    const over = await submit(
      v.token,
      g,
      await order(v.token, 'burger', 30000, [
        pick('cikar', ...many(OPTION_LIMITS.maxSelectionsPerLine + 1)),
      ]),
    );
    expect(over.data).toEqual({ statusCode: 400, message: 'INVALID_REQUEST' });
    const groups = Array.from({ length: OPTION_LIMITS.maxGroupsPerProduct + 1 }, (_, i) =>
      pick('g' + i),
    );
    expect((await submit(v.token, g, await order(v.token, 'burger', 30000, groups))).status).toBe(
      400,
    );
    // Exactly the limit passes the schema and reaches the menu check.
    const atLimit = await submit(
      v.token,
      g,
      await order(v.token, 'burger', 30000, [
        pick('cikar', ...many(OPTION_LIMITS.maxSelectionsPerLine)),
      ]),
    );
    expect(atLimit.status).toBe(422);
  });

  it('charges the spend limit and the total cap with the option-inclusive price', async () => {
    const v = await optioned({ settings: { ordering: { spendLimitMinor: 40000 } } });
    const g = await guest(v.token);
    const twoOat = await order(v.token, 'latte', 20500, [pick('sut', 'yulaf')], 2);
    // 2 x 18000 = 36000 fits, 2 x 20500 = 41000 does not.
    expect((await submit(v.token, g, twoOat)).data).toEqual({
      statusCode: 422,
      message: 'SPEND_LIMIT',
    });
    expect((await submit(v.token, g, await order(v.token, 'latte', 18000, [], 2))).status).toBe(
      201,
    );

    const w = await optioned();
    await owned(
      api,
      w.tenant,
      "UPDATE option_choices SET price_delta_minor = 2000000000 WHERE id = 'badem'",
    );
    const big = await order(w.token, 'latte', 2000018000, [pick('sut', 'badem')], 2);
    expect((await submit(w.token, await guest(w.token), big)).data).toEqual({
      statusCode: 422,
      message: 'TOTAL_LIMIT',
    });
  });
});

describe('options across tenants (criterion 6)', () => {
  it('refuses another tenant’s group and choice ids', async () => {
    // Örnek's own group at a Luwi point, and Luwi's group at the Örnek point.
    const luwi = await submit(
      cafe,
      await guest(cafe),
      await order(cafe, 'iced-latte', 19000, [pick('surup-secimi', 'vanilya')]),
    );
    expect(luwi.data.details.items).toEqual([
      { index: 0, productId: 'iced-latte', groupId: 'surup-secimi', reason: 'UNKNOWN_GROUP' },
    ]);
    const ornekBase = await cartFor(other, 'ONLINE', 'iced-latte');
    const ornek = await submit(other, await guest(other), {
      ...ornekBase,
      items: [{ ...ornekBase.items[0]!, selections: [pick('sut-secimi', 'yulaf')] }],
    });
    expect(ornek.data.details.items).toEqual([
      { index: 0, productId: 'iced-latte', groupId: 'sut-secimi', reason: 'UNKNOWN_GROUP' },
    ]);
    const own = await submit(other, await guest(other), {
      ...ornekBase,
      items: [
        {
          ...ornekBase.items[0]!,
          expectedUnitMinor: 10000,
          selections: [pick('surup-secimi', 'vanilya')],
        },
      ],
    });
    expect(own.status).toBe(201);
  });

  it('shows the runtime role no option row of another tenant', async () => {
    await withRuntime(async (db) => {
      await db.query('BEGIN');
      try {
        await db.query(
          "SELECT set_config('qr.tenant', tenant_id::text, true) FROM resolve_qr_link($1)",
          [hashQrToken(other)],
        );
        for (const table of [
          'option_groups',
          'option_choices',
          'product_option_groups',
          'menu_choice_overrides',
          'line_selections',
        ]) {
          const { rows } = await db.query(`SELECT DISTINCT tenant_id FROM ${table}`);
          expect({
            table,
            foreign: rows.filter((r) => r.tenant_id !== tenantOf('diger-1')),
          }).toEqual({
            table,
            foreign: [],
          });
        }
        expect(
          (await db.query("SELECT 1 FROM option_groups WHERE id = 'sut-secimi'")).rowCount,
        ).toBe(0);
      } finally {
        await db.query('ROLLBACK');
      }
    });
  });

  it('refuses another tenant’s ids in selections of a round written in the same transaction', async () => {
    // A real round and line of Örnek, written by the runtime role in one open transaction, so
    // the selection admission passes and only the tenant rules can refuse.
    const token = await guest(other);
    await withRuntime(async (db) => {
      await db.query('BEGIN');
      try {
        await db.query(
          "SELECT set_config('qr.tenant', tenant_id::text, true) FROM resolve_qr_link($1)",
          [hashQrToken(other)],
        );
        const ornek = tenantOf('diger-1');
        const session = await db.query('SELECT id, visit_id FROM guests WHERE token_hash = $1', [
          sha(token),
        ]);
        const { id: guestId, visit_id: visitId } = session.rows[0];
        const roundId = randomUUID();
        await db.query(
          // qr_runtime always sends the confirmed currency (rounds_currency_confirmed).
          `INSERT INTO rounds (tenant_id, id, visit_id, guest_id, point_id, menu_id, currency,
             request_key, fingerprint, payment_method, settings_version, settings, state,
             total_minor, note)
           VALUES ($1, $2, $3, $4, $5, $6, 'TRY', $7, 'f', 'ONLINE', $8, '{}', 'AWAITING_PAYMENT',
             10000, '')`,
          [
            ornek,
            roundId,
            visitId,
            guestId,
            seed.points['diger-1']?.pointId,
            seed.menus.ornek?.merkez,
            randomUUID(),
            '0'.repeat(32),
          ],
        );
        await db.query(
          `INSERT INTO lines (tenant_id, round_id, position, product_id, name, base_minor, unit_minor,
             tax_rate_bp, station, quantity, note)
           VALUES ($1, $2, 0, 'iced-latte', 'Iced Latte', 9000, 10000, 1000, 'BAR', 1, '')`,
          [ornek, roundId],
        );
        const select = async (tenant: string, group: string, choice: string) => {
          await db.query('SAVEPOINT s');
          try {
            await db.query(
              `INSERT INTO line_selections (tenant_id, round_id, line_position, position, group_id,
                 choice_id, group_name, choice_name, price_delta_minor)
               VALUES ($1, $2, 0, 0, $3, $4, 'Grup', 'Seçenek', 1000)`,
              [tenant, roundId, group, choice],
            );
            await db.query('RELEASE SAVEPOINT s');
            return null;
          } catch (error) {
            await db.query('ROLLBACK TO SAVEPOINT s');
            const { code, constraint } = error as { code?: string; constraint?: string };
            return { code, constraint };
          }
        };
        // Luwi's group and choice ids do not exist in Örnek: the tenant foreign key refuses.
        expect(await select(ornek, 'sut-secimi', 'yulaf')).toMatchObject({ code: '23503' });
        // A row claiming Luwi's tenant cannot see Örnek's line (RLS), so admission refuses it.
        expect(await select(tenantOf('salon-12'), 'surup-secimi', 'vanilya')).toEqual({
          code: '23514',
          constraint: 'line_selections_with_round',
        });
        // Control: Örnek's own choice on its own line is accepted.
        expect(await select(ornek, 'surup-secimi', 'vanilya')).toBeNull();
      } finally {
        await db.query('ROLLBACK');
      }
    });
  });
});
