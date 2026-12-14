import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  addMembership,
  adminCall,
  auditRows,
  createMember,
  createOwner,
  loginStaff,
  snapshotTenantMenu,
  useAdminApi,
} from './admin-support.js';
import { client, fixture } from './support.js';

const { api, su } = useAdminApi();

describe('K3 menu structure (menus, sections, items, choice overrides, bindings)', () => {
  it('supports full CRUD, archive/restore, section move, overrides, bindings and audit_log', async () => {
    const fx = await fixture(api, {
      products: [
        { id: 'iced-latte', price: 18000 },
        { id: 'espresso', price: 12000 },
      ],
      optionGroups: [
        {
          id: 'sut-secimi',
          name: { tr: 'Süt seçimi' },
          min: 0,
          max: 1,
          choices: [{ id: 'yulaf', name: { tr: 'Yulaf' }, priceDeltaMinor: 5000 }],
        },
      ],
    });
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    // 1. Menu CRUD + archive/restore
    const createdMenu = await adminCall(api, 'POST', 'menus', {
      cookie: token,
      headers: { 'X-Request-Id': 'req-menu-1' },
      body: { name: '  Yaz Menüsü  ' },
    });
    expect(createdMenu.status).toBe(201);
    expect(createdMenu.headers.get('etag')).toBe('"1"');
    const menuId = createdMenu.data.id as string;
    expect(createdMenu.data).toMatchObject({ name: 'Yaz Menüsü', version: 1, archivedAt: null });

    const patchedMenu = await adminCall(api, 'PATCH', `menus/${menuId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Kış Menüsü' },
    });
    expect(patchedMenu.status).toBe(200);
    expect(patchedMenu.data).toMatchObject({ name: 'Kış Menüsü', version: 2 });

    expect(
      (
        await adminCall(api, 'POST', `menus/${menuId}/archive`, {
          cookie: token,
          headers: { 'If-Match': '"2"' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await adminCall(api, 'POST', `menus/${menuId}/restore`, {
          cookie: token,
          headers: { 'If-Match': '"3"' },
        })
      ).status,
    ).toBe(200);
    const menuAudit = await auditRows(su, fx.tenant, 'menus', menuId);
    expect(menuAudit).toHaveLength(4);
    expect(menuAudit[0]).toMatchObject({
      actor_id: boss.id,
      action: 'INSERT',
      correlation_id: 'req-menu-1',
    });

    // 2. Sections CRUD + archive/restore + reorder
    const s1 = await adminCall(api, 'POST', `menus/${menuId}/sections`, {
      cookie: token,
      body: { id: 'sicak', name: { tr: 'Sıcak', en: 'Hot' } },
    });
    const s2 = await adminCall(api, 'POST', `menus/${menuId}/sections`, {
      cookie: token,
      body: { id: 'soguk', name: { tr: 'Soğuk', en: 'Cold' } },
    });
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);
    expect(s1.data.position).toBe(0);
    expect(s2.data.position).toBe(1);

    const patchedSec = await adminCall(api, 'PATCH', `menus/${menuId}/sections/sicak`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { name: { tr: 'Sıcak İçecekler' } },
    });
    expect(patchedSec.status).toBe(200);
    expect(patchedSec.data.version).toBe(2);

    // Non-permutation reorder -> 409 ORDER_MISMATCH
    expect(
      await adminCall(api, 'PUT', `menus/${menuId}/sections/order`, {
        cookie: token,
        body: { sectionIds: ['sicak'] },
      }),
    ).toMatchObject({ status: 409, data: { message: 'ORDER_MISMATCH' } });
    expect(
      await adminCall(api, 'PUT', `menus/${menuId}/sections/order`, {
        cookie: token,
        body: { sectionIds: ['sicak', 'sicak'] },
      }),
    ).toMatchObject({
      status: 400,
      data: { details: { fields: [{ field: 'sectionIds', reason: 'must contain distinct ids' }] } },
    });

    const reorderedSec = await adminCall(api, 'PUT', `menus/${menuId}/sections/order`, {
      cookie: token,
      body: { sectionIds: ['soguk', 'sicak'] },
    });
    expect(reorderedSec.status).toBe(200);
    expect(reorderedSec.data.items.map((s: { id: string }) => s.id)).toEqual(['soguk', 'sicak']);

    // 3. Menu items CRUD + move between sections + archive/restore + reorder
    const i1 = await adminCall(api, 'POST', `menus/${menuId}/sections/sicak/items`, {
      cookie: token,
      body: { productId: 'espresso', priceMinor: 11000 },
    });
    const i2 = await adminCall(api, 'POST', `menus/${menuId}/sections/sicak/items`, {
      cookie: token,
      body: { productId: 'iced-latte', priceMinor: 19000, available: true },
    });
    expect(i1.status).toBe(201);
    expect(i2.status).toBe(201);

    // Non-permutation item reorder -> 409 ORDER_MISMATCH
    expect(
      await adminCall(api, 'PUT', `menus/${menuId}/sections/sicak/items/order`, {
        cookie: token,
        body: { productIds: ['espresso', 'unknown-prod'] },
      }),
    ).toMatchObject({ status: 409, data: { message: 'ORDER_MISMATCH' } });
    expect(
      await adminCall(api, 'PUT', `menus/${menuId}/sections/sicak/items/order`, {
        cookie: token,
        body: { productIds: ['espresso', 'espresso'] },
      }),
    ).toMatchObject({
      status: 400,
      data: { details: { fields: [{ field: 'productIds', reason: 'must contain distinct ids' }] } },
    });

    const reorderedItems = await adminCall(
      api,
      'PUT',
      `menus/${menuId}/sections/sicak/items/order`,
      {
        cookie: token,
        body: { productIds: ['iced-latte', 'espresso'] },
      },
    );
    expect(reorderedItems.status).toBe(200);
    expect(reorderedItems.data.items.map((x: { productId: string }) => x.productId)).toEqual([
      'iced-latte',
      'espresso',
    ]);

    // Move iced-latte to soguk section & update price
    const moved = await adminCall(api, 'PATCH', `menus/${menuId}/items/iced-latte`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
      body: { sectionId: 'soguk', priceMinor: 20500, available: false },
    });
    expect(moved.status).toBe(200);
    expect(moved.data).toMatchObject({
      sectionId: 'soguk',
      priceMinor: 20500,
      available: false,
      version: 3,
    });

    expect(
      (
        await adminCall(api, 'POST', `menus/${menuId}/items/iced-latte/archive`, {
          cookie: token,
          headers: { 'If-Match': '"3"' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await adminCall(api, 'POST', `menus/${menuId}/items/iced-latte/restore`, {
          cookie: token,
          headers: { 'If-Match': '"4"' },
        })
      ).status,
    ).toBe(200);

    const itemAudit = await auditRows(su, fx.tenant, 'menu_items', `${menuId}:iced-latte`);
    expect(itemAudit.length).toBeGreaterThanOrEqual(4);
    expect(itemAudit[0]).toMatchObject({ actor_id: boss.id, action: 'INSERT' });

    // 4. Choice overrides: create (If-Match: "0") -> list -> get -> update -> delete (204)
    const putOv1 = await adminCall(
      api,
      'PUT',
      `menus/${menuId}/choice-overrides/sut-secimi/yulaf`,
      {
        cookie: token,
        headers: { 'If-Match': '"0"' },
        body: { priceDeltaMinor: 6500 },
      },
    );
    expect(putOv1.status).toBe(200);
    expect(putOv1.headers.get('etag')).toBe('"1"');
    expect(putOv1.data).toMatchObject({
      menuId,
      groupId: 'sut-secimi',
      choiceId: 'yulaf',
      priceDeltaMinor: 6500,
      available: null,
      version: 1,
    });

    const listOv = await adminCall(
      api,
      'GET',
      `menus/${menuId}/choice-overrides?groupId=sut-secimi`,
      { cookie: token },
    );
    expect(listOv.status).toBe(200);
    expect(listOv.data.items).toEqual([putOv1.data]);

    const putOv2 = await adminCall(
      api,
      'PUT',
      `menus/${menuId}/choice-overrides/sut-secimi/yulaf`,
      {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { priceDeltaMinor: 7000, available: false },
      },
    );
    expect(putOv2.status).toBe(200);
    expect(putOv2.headers.get('etag')).toBe('"2"');

    const delOv = await adminCall(
      api,
      'DELETE',
      `menus/${menuId}/choice-overrides/sut-secimi/yulaf`,
      { cookie: token, headers: { 'If-Match': '"2"' } },
    );
    expect(delOv.status).toBe(204);
    expect(
      (
        await adminCall(api, 'GET', `menus/${menuId}/choice-overrides/sut-secimi/yulaf`, {
          cookie: token,
        })
      ).status,
    ).toBe(404);
    expect(
      await auditRows(su, fx.tenant, 'menu_choice_overrides', `${menuId}:sut-secimi:yulaf`),
    ).toHaveLength(3);

    // 5. Menu bindings: list -> set on area (If-Match: "0") -> update -> remove (204)
    const initialBindings = await adminCall(api, 'GET', 'menu-bindings', { cookie: token });
    expect(initialBindings.status).toBe(200);
    expect(initialBindings.data.items).toHaveLength(1);
    expect(initialBindings.data.items[0]).toMatchObject({
      scope: 'branch',
      scopeId: fx.branchId,
      menuId: fx.menuId,
    });

    const putBind1 = await adminCall(api, 'PUT', `menu-bindings/area/${fx.areaId}`, {
      cookie: token,
      headers: { 'If-Match': '"0"' },
      body: { menuId },
    });
    expect(putBind1.status).toBe(200);
    expect(putBind1.headers.get('etag')).toBe('"1"');
    expect(putBind1.data).toMatchObject({
      scope: 'area',
      scopeId: fx.areaId,
      menuId,
      version: 1,
    });

    const putBind2 = await adminCall(api, 'PUT', `menu-bindings/area/${fx.areaId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { menuId: fx.menuId },
    });
    expect(putBind2.status).toBe(200);
    expect(putBind2.headers.get('etag')).toBe('"2"');

    const delBind = await adminCall(api, 'DELETE', `menu-bindings/area/${fx.areaId}`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(delBind.status).toBe(204);
    expect(await auditRows(su, fx.tenant, 'menu_bindings', `AREA:${fx.areaId}`)).toHaveLength(3);
  });

  it('enforces auth, TENANT_REQUIRED, STAFF read-only and MANAGER write across menu/override/binding routes', async () => {
    const fx = await fixture(api, {
      optionGroups: [
        {
          id: 'g1',
          name: { tr: 'G1' },
          min: 0,
          max: 1,
          choices: [{ id: 'c1', name: { tr: 'C1' } }],
        },
      ],
    });
    const other = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    const staff = await createMember(su, fx.tenant, 'STAFF');
    const multi = await createMember(su, fx.tenant, 'OWNER');
    await addMembership(su, other.tenant, multi.id, 'OWNER');

    const [bossLogin, managerLogin, staffLogin, noTenantLogin] = await Promise.all([
      loginStaff(api, boss),
      loginStaff(api, manager),
      loginStaff(api, staff),
      loginStaff(api, multi),
    ]);

    await adminCall(api, 'PUT', `menus/${fx.menuId}/choice-overrides/g1/c1`, {
      cookie: bossLogin.token,
      headers: { 'If-Match': '"0"' },
      body: { available: false },
    });

    const reads = [
      'menus',
      `menus/${fx.menuId}`,
      `menus/${fx.menuId}/sections`,
      `menus/${fx.menuId}/sections/kahve`,
      `menus/${fx.menuId}/sections/kahve/items`,
      `menus/${fx.menuId}/items/iced-latte`,
      `menus/${fx.menuId}/choice-overrides`,
      `menus/${fx.menuId}/choice-overrides/g1/c1`,
      'menu-bindings',
      `menu-bindings/branch/${fx.branchId}`,
    ];
    for (const path of reads) {
      expect((await adminCall(api, 'GET', path)).status).toBe(401);
      expect(await adminCall(api, 'GET', path, { cookie: noTenantLogin.token })).toMatchObject({
        status: 403,
        data: { message: 'TENANT_REQUIRED' },
      });
      expect((await adminCall(api, 'GET', path, { cookie: staffLogin.token })).status).toBe(200);
      expect((await adminCall(api, 'GET', path, { cookie: managerLogin.token })).status).toBe(200);
    }

    const writes: Array<{
      method: string;
      path: string;
      body?: unknown;
      headers?: Record<string, string>;
    }> = [
      { method: 'POST', path: 'menus', body: { name: 'X' } },
      {
        method: 'PATCH',
        path: `menus/${fx.menuId}`,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Y' },
      },
      { method: 'POST', path: `menus/${fx.menuId}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `menus/${fx.menuId}/restore`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `menus/${fx.menuId}/sections`, body: { name: { tr: 'X' } } },
      {
        method: 'PUT',
        path: `menus/${fx.menuId}/sections/order`,
        body: { sectionIds: ['kahve'] },
      },
      {
        method: 'PATCH',
        path: `menus/${fx.menuId}/sections/kahve`,
        headers: { 'If-Match': '"1"' },
        body: { name: { tr: 'Y' } },
      },
      {
        method: 'POST',
        path: `menus/${fx.menuId}/sections/kahve/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'POST',
        path: `menus/${fx.menuId}/sections/kahve/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'POST',
        path: `menus/${fx.menuId}/sections/kahve/items`,
        body: { productId: 'iced-latte', priceMinor: 100 },
      },
      {
        method: 'PUT',
        path: `menus/${fx.menuId}/sections/kahve/items/order`,
        body: { productIds: ['iced-latte'] },
      },
      {
        method: 'PATCH',
        path: `menus/${fx.menuId}/items/iced-latte`,
        headers: { 'If-Match': '"1"' },
        body: { priceMinor: 20000 },
      },
      {
        method: 'POST',
        path: `menus/${fx.menuId}/items/iced-latte/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'POST',
        path: `menus/${fx.menuId}/items/iced-latte/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'PUT',
        path: `menus/${fx.menuId}/choice-overrides/g1/c1`,
        headers: { 'If-Match': '"1"' },
        body: { available: true },
      },
      {
        method: 'DELETE',
        path: `menus/${fx.menuId}/choice-overrides/g1/c1`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'PUT',
        path: `menu-bindings/area/${fx.areaId}`,
        headers: { 'If-Match': '"0"' },
        body: { menuId: fx.menuId },
      },
      {
        method: 'DELETE',
        path: `menu-bindings/branch/${fx.branchId}`,
        headers: { 'If-Match': '"1"' },
      },
    ];

    const beforeStaff = await snapshotTenantMenu(su, fx.tenant);
    for (const w of writes) {
      expect(
        (await adminCall(api, w.method, w.path, { body: w.body, headers: w.headers })).status,
      ).toBe(401);
      expect(
        await adminCall(api, w.method, w.path, {
          cookie: noTenantLogin.token,
          body: w.body,
          headers: w.headers,
        }),
      ).toMatchObject({ status: 403, data: { message: 'TENANT_REQUIRED' } });
      expect(
        await adminCall(api, w.method, w.path, {
          cookie: staffLogin.token,
          body: w.body,
          headers: w.headers,
        }),
      ).toMatchObject({ status: 403, data: { message: 'PERMISSION_DENIED' } });
    }
    expect(await snapshotTenantMenu(su, fx.tenant)).toBe(beforeStaff);

    // MANAGER can create a menu and bind it to an area.
    const mgrMenu = await adminCall(api, 'POST', 'menus', {
      cookie: managerLogin.token,
      body: { name: 'MgrMenu' },
    });
    expect(mgrMenu.status).toBe(201);
    expect(
      (
        await adminCall(api, 'PUT', `menu-bindings/area/${fx.areaId}`, {
          cookie: managerLogin.token,
          headers: { 'If-Match': '"0"' },
          body: { menuId: mgrMenu.data.id },
        })
      ).status,
    ).toBe(200);
  });

  it('handles concurrent PATCH, concurrent PUT, concurrent reorders, idempotency and pagination cleanly', async () => {
    const fx = await fixture(api, {
      products: [
        { id: 'p1', price: 1000 },
        { id: 'p2', price: 2000 },
        { id: 'p3', price: 3000 },
      ],
      optionGroups: [
        {
          id: 'g1',
          name: { tr: 'G1' },
          min: 0,
          max: 1,
          choices: [{ id: 'c1', name: { tr: 'C1' } }],
        },
      ],
    });
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    // Concurrent PATCH on menu -> [200, 412]
    const [m1, m2] = await Promise.all([
      adminCall(api, 'PATCH', `menus/${fx.menuId}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { name: 'A' },
      }),
      adminCall(api, 'PATCH', `menus/${fx.menuId}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { name: 'B' },
      }),
    ]);
    expect([m1.status, m2.status].sort()).toEqual([200, 412]);

    // Concurrent first-write PUT on choice override -> [200, 412]
    const [o1, o2] = await Promise.all([
      adminCall(api, 'PUT', `menus/${fx.menuId}/choice-overrides/g1/c1`, {
        cookie: token,
        headers: { 'If-Match': '"0"' },
        body: { available: false },
      }),
      adminCall(api, 'PUT', `menus/${fx.menuId}/choice-overrides/g1/c1`, {
        cookie: token,
        headers: { 'If-Match': '"0"' },
        body: { priceDeltaMinor: 900 },
      }),
    ]);
    expect([o1.status, o2.status].sort()).toEqual([200, 412]);

    // Concurrent first-write PUT on menu binding -> [200, 412]
    const [b1, b2] = await Promise.all([
      adminCall(api, 'PUT', `menu-bindings/point/${fx.pointId}`, {
        cookie: token,
        headers: { 'If-Match': '"0"' },
        body: { menuId: fx.menuId },
      }),
      adminCall(api, 'PUT', `menu-bindings/point/${fx.pointId}`, {
        cookie: token,
        headers: { 'If-Match': '"0"' },
        body: { menuId: fx.menuId },
      }),
    ]);
    expect([b1.status, b2.status].sort()).toEqual([200, 412]);

    // Concurrent section reorders -> both 200, zero deadlocks, final order is a valid permutation
    for (const sid of ['s-a', 's-b']) {
      expect(
        (
          await adminCall(api, 'POST', `menus/${fx.menuId}/sections`, {
            cookie: token,
            body: { id: sid, name: { tr: sid } },
          })
        ).status,
      ).toBe(201);
    }
    const [sr1, sr2] = await Promise.all([
      adminCall(api, 'PUT', `menus/${fx.menuId}/sections/order`, {
        cookie: token,
        body: { sectionIds: ['s-b', 'kahve', 's-a'] },
      }),
      adminCall(api, 'PUT', `menus/${fx.menuId}/sections/order`, {
        cookie: token,
        body: { sectionIds: ['s-a', 's-b', 'kahve'] },
      }),
    ]);
    expect([sr1.status, sr2.status]).toEqual([200, 200]);
    const finalSections = (
      await adminCall(api, 'GET', `menus/${fx.menuId}/sections`, { cookie: token })
    ).data.items.map((s: { id: string }) => s.id);
    expect([
      ['s-b', 'kahve', 's-a'],
      ['s-a', 's-b', 'kahve'],
    ]).toContainEqual(finalSections);

    // Concurrent item reorders -> both 200, zero deadlocks, final order is a valid permutation
    const [ir1, ir2] = await Promise.all([
      adminCall(api, 'PUT', `menus/${fx.menuId}/sections/kahve/items/order`, {
        cookie: token,
        body: { productIds: ['p3', 'p1', 'p2'] },
      }),
      adminCall(api, 'PUT', `menus/${fx.menuId}/sections/kahve/items/order`, {
        cookie: token,
        body: { productIds: ['p2', 'p3', 'p1'] },
      }),
    ]);
    expect([ir1.status, ir2.status]).toEqual([200, 200]);
    const finalItems = (
      await adminCall(api, 'GET', `menus/${fx.menuId}/sections/kahve/items`, { cookie: token })
    ).data.items.map((x: { productId: string }) => x.productId);
    expect([
      ['p3', 'p1', 'p2'],
      ['p2', 'p3', 'p1'],
    ]).toContainEqual(finalItems);

    // Idempotent creates on menu, section and item
    const mKey = randomUUID();
    const mc1 = await adminCall(api, 'POST', 'menus', {
      cookie: token,
      headers: { 'Idempotency-Key': mKey },
      body: { name: 'IdemMenu' },
    });
    const mc2 = await adminCall(api, 'POST', 'menus', {
      cookie: token,
      headers: { 'Idempotency-Key': mKey },
      body: { name: 'IdemMenu' },
    });
    expect(mc1.status).toBe(201);
    expect(mc2.data).toEqual(mc1.data);
    expect(
      await adminCall(api, 'POST', 'menus', {
        cookie: token,
        headers: { 'Idempotency-Key': mKey },
        body: { name: 'OtherMenu' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });

    const iKey = randomUUID();
    const ic1 = await adminCall(api, 'POST', `menus/${mc1.data.id}/sections`, {
      cookie: token,
      body: { id: 'sec1', name: { tr: 'S1' } },
    });
    expect(ic1.status).toBe(201);
    const it1 = await adminCall(api, 'POST', `menus/${mc1.data.id}/sections/sec1/items`, {
      cookie: token,
      headers: { 'Idempotency-Key': iKey },
      body: { productId: 'p1', priceMinor: 1500 },
    });
    const it2 = await adminCall(api, 'POST', `menus/${mc1.data.id}/sections/sec1/items`, {
      cookie: token,
      headers: { 'Idempotency-Key': iKey },
      body: { productId: 'p1', priceMinor: 1500 },
    });
    expect(it1.status).toBe(201);
    expect(it2.data).toEqual(it1.data);
    expect(
      await adminCall(api, 'POST', `menus/${mc1.data.id}/sections/sec1/items`, {
        cookie: token,
        headers: { 'Idempotency-Key': iKey },
        body: { productId: 'p1', priceMinor: 9999 },
      }),
    ).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });
  });

  it('guest flow: price change via admin API causes PRICE_CHANGED on open guest cart, then succeeds after confirmation', async () => {
    const fx = await fixture(api, { products: [{ id: 'iced-latte', price: 18000 }] });
    const boss = await createOwner(api, fx.tenant);
    const { token: staffCookie } = await loginStaff(api, boss);
    const guestApi = client(api);

    // Guest opens session and prepares a cart at the old price (18000).
    const guestToken = await guestApi.guest(fx.token);
    const cart = await guestApi.cartFor(fx.token, 'PAY_LATER', 'iced-latte');
    expect(cart.items[0]!.expectedUnitMinor).toBe(18000);

    // Staff raises the price to 21500 via the K3 admin API.
    const updated = await adminCall(api, 'PATCH', `menus/${fx.menuId}/items/iced-latte`, {
      cookie: staffCookie,
      headers: { 'If-Match': '"1"' },
      body: { priceMinor: 21500 },
    });
    expect(updated.status).toBe(200);
    expect(updated.data.priceMinor).toBe(21500);

    // Guest submits the open cart with the old expected price -> 409 PRICE_CHANGED.
    const rejected = await guestApi.submit(fx.token, guestToken, cart);
    expect(rejected.status).toBe(409);
    expect(rejected.data).toMatchObject({
      statusCode: 409,
      message: 'PRICE_CHANGED',
      details: {
        items: [
          {
            index: 0,
            productId: 'iced-latte',
            reason: 'PRICE_CHANGED',
            currentUnitMinor: 21500,
          },
        ],
      },
    });

    // Guest re-confirms at the new price -> 201 Created.
    const confirmed = await guestApi.submit(fx.token, guestToken, {
      ...cart,
      items: [{ productId: 'iced-latte', expectedUnitMinor: 21500, quantity: 1 }],
    });
    expect(confirmed.status).toBe(201);
    expect(confirmed.data.totalMinor).toBe(21500);
  });

  it('guest flow: archiving a product via admin API removes it from the guest menu, and restoring brings it back', async () => {
    const fx = await fixture(api, {
      products: [
        { id: 'iced-latte', price: 18000 },
        { id: 'espresso', price: 12000 },
      ],
    });
    const boss = await createOwner(api, fx.tenant);
    const { token: staffCookie } = await loginStaff(api, boss);
    const guestApi = client(api);

    const itemIds = async () => {
      const m = await guestApi.menu(fx.token);
      return m.sections.flatMap((s: { items: { id: string }[] }) => s.items.map((i) => i.id));
    };

    expect(await itemIds()).toEqual(['iced-latte', 'espresso']);

    // Staff archives iced-latte -> disappears from guest menu immediately.
    const archived = await adminCall(api, 'POST', 'products/iced-latte/archive', {
      cookie: staffCookie,
      headers: { 'If-Match': '"1"' },
    });
    expect(archived.status).toBe(200);
    expect(await itemIds()).toEqual(['espresso']);

    // Staff restores iced-latte -> reappears in guest menu.
    const restored = await adminCall(api, 'POST', 'products/iced-latte/restore', {
      cookie: staffCookie,
      headers: { 'If-Match': '"2"' },
    });
    expect(restored.status).toBe(200);
    expect(await itemIds()).toEqual(['iced-latte', 'espresso']);
  });
});
