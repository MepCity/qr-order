import { checkTenantDefinition, type MenuDefinition } from '@qr/database';
import { resolveSettings } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  ATASEHIR_OVERRIDES,
  KADIKOY_OVERRIDES,
  LUWI_PRODUCT_OPTIONS,
  atasehirCatalog,
  luwi,
  ornek,
} from '../src/index.js';

const menu = (key: string): MenuDefinition => {
  const found = luwi.menus.find((m) => m.key === key);
  if (!found) throw new Error('missing menu ' + key);
  return found;
};
const items = (m: MenuDefinition) => m.sections.flatMap((s) => s.items);
const priceOf = (m: MenuDefinition, id: string) =>
  items(m).find((i) => i.productId === id)?.priceMinor;

describe('Luwi House Ataşehir catalogue', () => {
  it('keeps every item in a populated category', () => {
    expect(atasehirCatalog.categories).toHaveLength(20);
    expect(atasehirCatalog.items).toHaveLength(147);
    expect(new Set(atasehirCatalog.items.map((item) => item.categoryId))).toEqual(
      new Set(atasehirCatalog.categories.map((category) => category.id)),
    );
  });

  it('uses unique stable slugs and bilingual names', () => {
    for (const records of [atasehirCatalog.categories, atasehirCatalog.items]) {
      expect(new Set(records.map((record) => record.id)).size).toBe(records.length);
      for (const record of records) {
        expect(record.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        expect(record.name.trim()).not.toBe('');
        expect(record.nameEn.trim()).not.toBe('');
        expect(record.nameEn).not.toContain('&amp;');
      }
    }
  });

  it('retains the reference prices in integer kuruş', () => {
    const prices = atasehirCatalog.items.map((item) => item.priceMinor);
    expect(prices.every((price) => Number.isSafeInteger(price) && price > 0)).toBe(true);
    expect(prices.reduce((total, price) => total + price, 0)).toBe(4_775_200);
    expect(atasehirCatalog.items.find((item) => item.id === 'iced-latte')).toMatchObject({
      categoryId: 'soguk-kahveler',
      name: 'Iced Latte',
      priceMinor: 18_000,
    });
  });
});

describe('Luwi House Coffee tenant', () => {
  it('passes the tenant checks, as does the second tenant', () => {
    expect(checkTenantDefinition(luwi)).toEqual([]);
    expect(checkTenantDefinition(ornek)).toEqual([]);
  });

  it('builds the Ataşehir menu from all 147 items in 20 sections, in catalogue order', () => {
    const atasehir = menu('atasehir');
    expect(atasehir.sections).toHaveLength(20);
    expect(atasehir.sections.slice(0, 5).map((s) => s.id)).toEqual([
      'sicak-kahveler',
      'soguk-kahveler',
      'tatlilar',
      'kampanyalar',
      'kahvalti',
    ]);
    expect(
      items(atasehir)
        .map((i) => i.productId)
        .sort(),
    ).toEqual(atasehirCatalog.items.map((i) => i.id).sort());
    const kampanyalar = atasehir.sections.find((s) => s.id === 'kampanyalar');
    expect(kampanyalar?.items.map((i) => i.productId)).toEqual(
      atasehirCatalog.items.filter((i) => i.categoryId === 'kampanyalar').map((i) => i.id),
    );
    // Set menus take their drink (and burger) as options now, so nothing is held back.
    expect(items(atasehir).filter((i) => i.available === false)).toEqual([]);
  });

  it('builds the Kadıköy menu with 117 items in 11 sections, every name in tr and en', () => {
    const kadikoy = menu('kadikoy');
    expect(kadikoy.sections).toHaveLength(11);
    expect(items(kadikoy)).toHaveLength(117);
    const products = new Map(luwi.products.map((p) => [p.id, p]));
    for (const section of kadikoy.sections) {
      expect(Object.keys(section.name).sort()).toEqual(['en', 'tr']);
      for (const item of section.items)
        expect(Object.keys(products.get(item.productId)?.name ?? {}).sort()).toEqual(['en', 'tr']);
    }
  });

  it('shares one product card between branches, each at its own price', () => {
    const shared = luwi.products.filter((p) => p.id === 'espresso');
    expect(shared).toHaveLength(1);
    expect(priceOf(menu('atasehir'), 'espresso')).toBe(10_000);
    expect(priceOf(menu('kadikoy'), 'espresso')).toBe(12_000);
    expect(priceOf(menu('atasehir'), 'latte')).toBe(18_000);
    expect(priceOf(menu('kadikoy'), 'latte')).toBe(22_000);
    expect(priceOf(menu('kadikoy'), 'cay-bardak')).toBe(7_000);
    const both = items(menu('kadikoy')).filter((i) =>
      atasehirCatalog.items.some((a) => a.id === i.productId),
    );
    expect(both.length).toBeGreaterThan(70);
  });

  it('defines the demo points and their payment settings', () => {
    const [atasehir, kadikoy] = luwi.brands[0]?.branches ?? [];
    expect(
      atasehir?.areas.map((a) => [
        a.name,
        a.settings?.payment?.methods,
        a.points.map((p) => p.alias),
      ]),
    ).toEqual([
      ['Salon', ['PAY_LATER'], ['salon-12']],
      ['Bahçe', ['ONLINE'], ['bahce-7']],
      ['Otel', ['ONLINE', 'ROOM_CHARGE'], ['oda-204']],
    ]);
    expect(kadikoy?.areas.flatMap((a) => a.points.map((p) => p.alias))).toEqual(['kadikoy-5']);
  });

  it('opens café tables automatically and leaves hotel rooms to staff', () => {
    const [atasehir] = luwi.brands[0]?.branches ?? [];
    const layers = (area: string) => {
      const found = atasehir?.areas.find((a) => a.name === area);
      return [
        { level: 'TENANT' as const, scopeId: 't', document: luwi.settings ?? {} },
        { level: 'AREA' as const, scopeId: area, document: found?.settings ?? {} },
      ];
    };
    expect(resolveSettings(layers('Salon'), []).visit).toEqual({ mode: 'AUTO', idleMinutes: 45 });
    expect(resolveSettings(layers('Bahçe'), []).visit).toEqual({ mode: 'AUTO', idleMinutes: 45 });
    expect(resolveSettings(layers('Otel'), []).visit.mode).toBe('STAFF');
    // Guests at tables may call staff (POST /calls); hotel rooms may not.
    expect(resolveSettings(layers('Salon'), []).service).toEqual({ callWaiter: true });
    expect(resolveSettings(layers('Bahçe'), []).service).toEqual({ callWaiter: true });
    expect(resolveSettings(layers('Otel'), []).service).toEqual({ callWaiter: false });
  });
});

describe('Luwi options (assumed sample data)', () => {
  const groupsOf = (id: string) => luwi.products.find((p) => p.id === id)?.optionGroups ?? [];
  const group = (id: string) => luwi.optionGroups?.find((g) => g.id === id);

  it('offers milk and an extra shot on coffees, doneness and removals on burgers', () => {
    expect(groupsOf('latte')).toEqual(['sut-secimi', 'ek-shot']);
    expect(groupsOf('iced-latte')).toEqual(['sut-secimi', 'ek-shot']);
    expect(groupsOf('matcha-latte')).toEqual(['sut-secimi']);
    expect(groupsOf('americano')).toEqual(['ek-shot']);
    expect(groupsOf('espresso')).toEqual([]);
    expect(groupsOf('klasik-burger')).toEqual(['pisirme-derecesi', 'cikarilacak-malzeme']);
    expect(groupsOf('tavuk-burger')).toEqual(['cikarilacak-malzeme']);
    // A plain coffee stays orderable without a choice; doneness is required.
    expect(group('sut-secimi')).toMatchObject({ min: 0, max: 1 });
    expect(group('pisirme-derecesi')).toMatchObject({ min: 1, max: 1 });
  });

  it('builds every set menu from a required drink choice of real drink cards', () => {
    const sets = atasehirCatalog.items.filter((i) => i.name.includes('+ İçecek'));
    expect(sets.map((s) => s.id).sort()).toEqual([
      '2-lahmacun-icecek-sutlac',
      'burger-cesitleri-icecek',
      'cajun-tavuk-icecek',
      'karisik-pizza-icecek',
      'kusbasi-kasarli-pide-icecek',
    ]);
    for (const set of sets) expect(groupsOf(set.id)).toContain('set-icecek');
    expect(groupsOf('burger-cesitleri-icecek')).toEqual(['set-burger', 'set-icecek']);
    const products = new Map(luwi.products.map((p) => [p.id, p]));
    for (const id of ['set-icecek', 'set-burger']) {
      const g = group(id);
      expect(g?.min).toBe(1);
      for (const choice of g?.choices ?? [])
        expect(products.has(choice.productId ?? '')).toBe(true);
    }
    expect(
      group('set-icecek')?.choices.every((c) => products.get(c.productId ?? '')?.station === 'BAR'),
    ).toBe(true);
    expect(
      group('set-burger')?.choices.every(
        (c) => products.get(c.productId ?? '')?.station === 'KITCHEN',
      ),
    ).toBe(true);
  });

  it('links only products that exist', () => {
    const ids = new Set(luwi.products.map((p) => p.id));
    for (const id of LUWI_PRODUCT_OPTIONS.keys()) expect(ids.has(id)).toBe(true);
  });

  it('overrides at least one choice differently in Ataşehir and Kadıköy', () => {
    expect(menu('atasehir').choiceOverrides).toBe(ATASEHIR_OVERRIDES);
    expect(menu('kadikoy').choiceOverrides).toBe(KADIKOY_OVERRIDES);
    expect(ATASEHIR_OVERRIDES).toContainEqual({
      groupId: 'sut-secimi',
      choiceId: 'badem',
      available: false,
    });
    expect(KADIKOY_OVERRIDES).toContainEqual({
      groupId: 'sut-secimi',
      choiceId: 'yulaf',
      priceDeltaMinor: 6000,
    });
    const oat = group('sut-secimi')?.choices.find((c) => c.id === 'yulaf');
    expect(oat?.priceDeltaMinor).toBe(5000);
  });

  it('gives the second tenant a group of its own for isolation tests', () => {
    expect(ornek.optionGroups?.map((g) => g.id)).toEqual(['surup-secimi']);
    expect(luwi.optionGroups?.some((g) => g.id === 'surup-secimi')).toBe(false);
  });
});
