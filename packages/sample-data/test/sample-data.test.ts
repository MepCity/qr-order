import { checkTenantDefinition, type MenuDefinition } from '@qr/database';
import { resolveSettings } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { BUNDLES_WITHOUT_OPTIONS, atasehirCatalog, luwi, ornek } from '../src/index.js';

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
    expect(
      items(atasehir)
        .filter((i) => i.available === false)
        .map((i) => i.productId),
    ).toEqual([...BUNDLES_WITHOUT_OPTIONS]);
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
  });
});
