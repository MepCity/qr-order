import { MENU_LIMITS, OPTION_LIMITS } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { adminCall, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { fixture } from './support.js';

const { api } = useAdminApi();

/** A tenant with an owner session; `call` runs admin requests as that owner. */
async function owner() {
  const fx = await fixture(api, { products: [{ id: 'latte', price: 9000 }] });
  const boss = await createOwner(api, fx.tenant);
  const { token } = await loginStaff(api, boss);
  const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
    adminCall(api, method, path, { cookie: token, body, headers });
  /** The current version of a resource as an If-Match value. */
  const etag = async (path: string) => {
    const r = await call('GET', path);
    return { 'If-Match': r.headers.get('etag') ?? '' };
  };
  return { fx, call, etag };
}

const status = (r: { status: number; data?: { message?: string } }) => ({
  status: r.status,
  message: r.data?.message,
});
const conflict = (message: string) => ({ status: 409, message });

describe('K3 menu invariants through the admin API', () => {
  it('validates names and descriptions against MENU_LIMITS', async () => {
    const { call } = await owner();
    const { maxNameLength, maxDescriptionLength, maxLocales } = MENU_LIMITS;
    const product = (name: Record<string, string>, description: Record<string, string> | null) =>
      call('POST', 'products', { name, description, taxRateBp: 1000, station: 'BAR' });
    expect((await product({ tr: 'a'.repeat(maxNameLength) }, null)).status).toBe(201);
    expect(status(await product({ tr: 'a'.repeat(maxNameLength + 1) }, null))).toEqual({
      status: 400,
      message: 'INVALID_REQUEST',
    });
    expect((await product({ tr: 'P' }, { tr: 'd'.repeat(maxDescriptionLength) })).status).toBe(201);
    expect((await product({ tr: 'P' }, { tr: 'd'.repeat(maxDescriptionLength + 1) })).status).toBe(
      400,
    );
    const many = Object.fromEntries(
      Array.from({ length: maxLocales + 1 }, (_, i) => ['a' + String.fromCharCode(97 + i), 'x']),
    );
    expect((await product(many, null)).status).toBe(400);
    expect((await call('POST', 'menus', { name: 'm'.repeat(maxNameLength) })).status).toBe(201);
    expect((await call('POST', 'menus', { name: 'm'.repeat(maxNameLength + 1) })).status).toBe(400);
  });

  it('answers PARENT_ARCHIVED for anything becoming live under an archived parent', async () => {
    const { fx, call, etag } = await owner();
    const menu = (await call('POST', 'menus', { name: 'Yan' })).data;
    expect(
      (await call('POST', `menus/${menu.id}/archive`, undefined, { 'If-Match': '"1"' })).status,
    ).toBe(200);
    expect(
      status(await call('POST', `menus/${menu.id}/sections`, { id: 's', name: { tr: 'S' } })),
    ).toEqual(conflict('PARENT_ARCHIVED'));
    expect(
      status(
        await call(
          'PUT',
          `menu-bindings/point/${fx.pointId}`,
          { menuId: menu.id },
          { 'If-Match': '"0"' },
        ),
      ),
    ).toEqual(conflict('PARENT_ARCHIVED'));

    await call('POST', 'products', {
      id: 'kola',
      name: { tr: 'Kola' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    await call('POST', 'products/kola/archive', undefined, { 'If-Match': '"1"' });
    expect(
      status(
        await call('POST', `menus/${fx.menuId}/sections/kahve/items`, {
          productId: 'kola',
          priceMinor: 100,
        }),
      ),
    ).toEqual(conflict('PARENT_ARCHIVED'));

    await call('POST', 'option-groups', { id: 'g', name: { tr: 'G' }, min: 0, max: 1 });
    await call('POST', 'option-groups/g/choices', { id: 'a', name: { tr: 'A' } });
    expect(
      status(
        await call('POST', 'option-groups/g/choices', {
          id: 'k',
          name: { tr: 'K' },
          productId: 'kola',
        }),
      ),
    ).toEqual(conflict('PARENT_ARCHIVED'));
    await call('POST', 'option-groups/g/archive', undefined, { 'If-Match': '"1"' });
    expect(
      status(await call('POST', 'option-groups/g/choices', { id: 'b', name: { tr: 'B' } })),
    ).toEqual(conflict('PARENT_ARCHIVED'));
    expect(
      status(
        await call(
          'PUT',
          'products/latte/option-groups',
          { groupIds: ['g'] },
          await etag('products/latte'),
        ),
      ),
    ).toEqual(conflict('PARENT_ARCHIVED'));
    await call('POST', 'option-groups/g/restore', undefined, await etag('option-groups/g'));
    await call('POST', 'option-groups/g/choices/a/archive', undefined, { 'If-Match': '"1"' });
    expect(
      status(
        await call(
          'PUT',
          `menus/${fx.menuId}/choice-overrides/g/a`,
          { available: false },
          { 'If-Match': '"0"' },
        ),
      ),
    ).toEqual(conflict('PARENT_ARCHIVED'));
  });

  it('answers MENU_BOUND when archiving a bound menu, and archives it once unbound', async () => {
    const { fx, call } = await owner();
    const menu = (await call('POST', 'menus', { name: 'Bahçe' })).data;
    const bound = await call(
      'PUT',
      `menu-bindings/point/${fx.pointId}`,
      { menuId: menu.id },
      { 'If-Match': '"0"' },
    );
    expect(bound.status).toBe(200);
    expect(
      status(await call('POST', `menus/${menu.id}/archive`, undefined, { 'If-Match': '"1"' })),
    ).toEqual(conflict('MENU_BOUND'));
    const unbound = await call('DELETE', `menu-bindings/point/${fx.pointId}`, undefined, {
      'If-Match': bound.headers.get('etag') ?? '',
    });
    expect(unbound.status).toBe(204);
    expect(
      (await call('POST', `menus/${menu.id}/archive`, undefined, { 'If-Match': '"1"' })).status,
    ).toBe(200);
  });

  it('answers OPTION_LIMIT and OPTION_SELF_REFERENCE, and lets one of two racing choices fill a group', async () => {
    const { call, etag } = await owner();
    await call('POST', 'products', {
      id: 'menu',
      name: { tr: 'Menü' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    await call('POST', 'option-groups', { id: 'on', name: { tr: 'On' }, min: 0, max: 10 });
    await call('POST', 'option-groups', { id: 'dokuz', name: { tr: 'Dokuz' }, min: 0, max: 9 });
    await call('POST', 'option-groups', { id: 'iki', name: { tr: 'İki' }, min: 0, max: 2 });
    for (const id of ['on', 'dokuz', 'iki'])
      await call('POST', `option-groups/${id}/choices`, { id: 'x', name: { tr: 'X' } });
    expect(
      status(
        await call(
          'PUT',
          'products/latte/option-groups',
          { groupIds: ['on', 'dokuz', 'iki'] },
          await etag('products/latte'),
        ),
      ),
    ).toEqual(conflict('OPTION_LIMIT'));
    expect(
      (
        await call(
          'PUT',
          'products/latte/option-groups',
          { groupIds: ['on', 'dokuz'] },
          await etag('products/latte'),
        )
      ).status,
    ).toBe(200);
    expect(
      status(
        await call('PATCH', 'option-groups/dokuz', { max: 11 }, await etag('option-groups/dokuz')),
      ),
    ).toEqual(conflict('OPTION_LIMIT'));

    // A set menu containing itself, from both sides.
    await call('POST', 'option-groups/iki/choices', {
      id: 'menu',
      name: { tr: 'Menü' },
      productId: 'menu',
    });
    expect(
      status(
        await call(
          'PUT',
          'products/menu/option-groups',
          { groupIds: ['iki'] },
          await etag('products/menu'),
        ),
      ),
    ).toEqual(conflict('OPTION_SELF_REFERENCE'));
    expect(
      status(
        await call(
          'PATCH',
          'option-groups/on/choices/x',
          { productId: 'latte' },
          await etag('option-groups/on/choices/x'),
        ),
      ),
    ).toEqual(conflict('OPTION_SELF_REFERENCE'));

    // Choices: the group has x; fill it to one short of the limit, then race two creates.
    for (let i = 2; i < OPTION_LIMITS.maxChoicesPerGroup; i++)
      expect(
        (await call('POST', 'option-groups/on/choices', { id: 'c' + i, name: { tr: 'C' } })).status,
      ).toBe(201);
    const raced = await Promise.all(
      ['y', 'z'].map((id) => call('POST', 'option-groups/on/choices', { id, name: { tr: 'C' } })),
    );
    expect(raced.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(raced.find((r) => r.status === 409)?.data.message).toBe('OPTION_LIMIT');
  });

  it('reports whether option groups let a guest order a product, on product and group reads', async () => {
    const { call, etag } = await owner();
    await call('POST', 'products', {
      id: 'su',
      name: { tr: 'Su' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    await call('POST', 'option-groups', { id: 'icecek', name: { tr: 'İçecek' }, min: 1, max: 1 });
    await call('POST', 'option-groups/icecek/choices', {
      id: 'su',
      name: { tr: 'Su' },
      productId: 'su',
    });
    await call(
      'PUT',
      'products/latte/option-groups',
      { groupIds: ['icecek'] },
      await etag('products/latte'),
    );
    const product = async () => (await call('GET', 'products/latte')).data;
    const group = async () => (await call('GET', 'option-groups/icecek')).data;
    expect(await product()).toMatchObject({ orderable: true, unsatisfiedGroupIds: [] });
    expect(await group()).toMatchObject({ sellableChoices: 1, satisfiable: true });
    // The component product is archived: the only choice no longer sells (like the guest menu).
    await call('POST', 'products/su/archive', undefined, await etag('products/su'));
    expect(await product()).toMatchObject({ orderable: false, unsatisfiedGroupIds: ['icecek'] });
    expect(await group()).toMatchObject({ sellableChoices: 0, satisfiable: false });
    const listed = (await call('GET', 'products')).data.items.find(
      (p: { id: string }) => p.id === 'latte',
    );
    expect(listed).toMatchObject({ orderable: false, unsatisfiedGroupIds: ['icecek'] });
    await call('POST', 'products/su/restore', undefined, await etag('products/su'));
    // Sold out is the same answer; archiving the required group itself drops it from the product.
    await call(
      'PATCH',
      'option-groups/icecek/choices/su',
      { available: false },
      await etag('option-groups/icecek/choices/su'),
    );
    expect(await product()).toMatchObject({ orderable: false });
    await call(
      'POST',
      'option-groups/icecek/archive',
      undefined,
      await etag('option-groups/icecek'),
    );
    expect(await product()).toMatchObject({ orderable: true, unsatisfiedGroupIds: [] });
  });

  it('searches product names in any language, case-insensitively, within the tenant only', async () => {
    const { call } = await owner();
    const other = await owner();
    await other.call('POST', 'products', {
      id: 'latte-b',
      name: { tr: 'Latte B' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    await call('POST', 'products', {
      id: 'caramel',
      name: { tr: 'Karamelli Latte', en: 'Caramel latte' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    await call('POST', 'products', {
      id: 'cay',
      name: { tr: 'Çay', en: 'Tea' },
      taxRateBp: 1000,
      station: 'BAR',
    });
    const ids = async (query: string) =>
      (await call('GET', 'products?' + query)).data.items.map((p: { id: string }) => p.id).sort();
    expect(await ids('q=LATT')).toEqual(['caramel', 'latte']);
    expect(await ids('q=' + encodeURIComponent('  çA '))).toEqual(['cay']);
    expect(await ids('q=TEA')).toEqual(['cay']);
    expect(await ids('q=nothing')).toEqual([]);
    expect(await ids('q=%25')).toEqual([]);
    // Pages of the filtered list, in creation order.
    const first = (await call('GET', 'products?q=latte&limit=1')).data;
    expect(first.items.map((p: { id: string }) => p.id)).toEqual(['latte']);
    const second = (await call('GET', `products?q=latte&limit=1&cursor=${first.nextCursor}`)).data;
    expect(second.items.map((p: { id: string }) => p.id)).toEqual(['caramel']);
    expect(second.nextCursor).toBeNull();
    for (const bad of [
      'q=',
      'q=%20%20',
      'q=' + 'a'.repeat(MENU_LIMITS.maxNameLength + 1),
      'q=a&q=b',
    ])
      expect({ bad, status: (await call('GET', 'products?' + bad)).status }).toEqual({
        bad,
        status: 400,
      });
  });
});
