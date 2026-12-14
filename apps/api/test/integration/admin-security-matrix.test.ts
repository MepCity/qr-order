import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SAFE_METHODS } from '../../src/admin/admin-http.js';
import { ADMIN_PREFIX, SERVED_ROUTES } from '../../src/http.js';
import {
  PANEL_ORIGIN,
  adminCall,
  createOwner,
  loginStaff,
  snapshotTenantMenu,
  useAdminApi,
} from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

describe('K2 + K3 security matrices', () => {
  it('blocks every cross-tenant read and write with 404 and leaves tenant B byte-for-byte unchanged', async () => {
    const tenantA = await fixture(api);
    const tenantB = await fixture(api);
    const ownerA = await createOwner(api, tenantA.tenant);
    const ownerB = await createOwner(api, tenantB.tenant);
    const { token: cookieA } = await loginStaff(api, ownerA);
    const { token: cookieB } = await loginStaff(api, ownerB);

    // Prepare every K2 + K3 resource type in Tenant B (using B-only slugs so A cannot collide).
    const brandB = (
      await adminCall(api, 'POST', 'brands', { cookie: cookieB, body: { name: 'BrandB' } })
    ).data;
    const branchB = (
      await adminCall(api, 'POST', 'branches', {
        cookie: cookieB,
        body: {
          brandId: brandB.id,
          name: 'BranchB',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      })
    ).data;
    const areaB = (
      await adminCall(api, 'POST', 'areas', {
        cookie: cookieB,
        body: { branchId: branchB.id, name: 'AreaB' },
      })
    ).data;
    const pointB = (
      await adminCall(api, 'POST', 'points', {
        cookie: cookieB,
        body: { branchId: branchB.id, areaId: areaB.id, kind: 'TABLE', label: { tr: 'B1' } },
      })
    ).data;
    const qrB = (await adminCall(api, 'POST', `points/${pointB.id}/qr-links`, { cookie: cookieB }))
      .data;
    const prodB = (
      await adminCall(api, 'POST', 'products', {
        cookie: cookieB,
        body: { id: 'prod-only-b', name: { tr: 'Urun B' }, taxRateBp: 1000, station: 'BAR' },
      })
    ).data;
    const groupB = (
      await adminCall(api, 'POST', 'option-groups', {
        cookie: cookieB,
        body: { id: 'grp-only-b', name: { tr: 'Grup B' }, min: 0, max: 1 },
      })
    ).data;
    const choiceB = (
      await adminCall(api, 'POST', `option-groups/${groupB.id}/choices`, {
        cookie: cookieB,
        body: { id: 'ch-only-b', name: { tr: 'Secenek B' }, priceDeltaMinor: 500 },
      })
    ).data;
    const menuB = (
      await adminCall(api, 'POST', 'menus', { cookie: cookieB, body: { name: 'MenuB' } })
    ).data;
    const secB = (
      await adminCall(api, 'POST', `menus/${menuB.id}/sections`, {
        cookie: cookieB,
        body: { id: 'sec-only-b', name: { tr: 'Bolum B' } },
      })
    ).data;
    await adminCall(api, 'POST', `menus/${menuB.id}/sections/${secB.id}/items`, {
      cookie: cookieB,
      body: { productId: prodB.id, priceMinor: 15000 },
    });
    await adminCall(api, 'PUT', `menus/${menuB.id}/choice-overrides/${groupB.id}/${choiceB.id}`, {
      cookie: cookieB,
      headers: { 'If-Match': '"0"' },
      body: { available: false },
    });
    await adminCall(api, 'PUT', `menu-bindings/branch/${branchB.id}`, {
      cookie: cookieB,
      headers: { 'If-Match': '"0"' },
      body: { menuId: menuB.id },
    });
    // Also create a shared slug in both tenants to prove tenant A cannot affect tenant B's copy.
    await adminCall(api, 'POST', 'products', {
      cookie: cookieB,
      body: { id: 'shared-slug', name: { tr: 'B Kopyasi' }, taxRateBp: 1000, station: 'BAR' },
    });
    await adminCall(api, 'POST', 'products', {
      cookie: cookieA,
      body: { id: 'shared-slug', name: { tr: 'A Kopyasi' }, taxRateBp: 1000, station: 'BAR' },
    });
    const groupA = (
      await adminCall(api, 'POST', 'option-groups', {
        cookie: cookieA,
        body: { id: 'grp-only-a', name: { tr: 'Grup A' }, min: 0, max: 1 },
      })
    ).data;

    const beforeB = await snapshotTenantMenu(su, tenantB.tenant);

    // Mutate tenant A's shared-slug product: must never touch tenant B.
    const patchedSharedA = await adminCall(api, 'PATCH', 'products/shared-slug', {
      cookie: cookieA,
      headers: { 'If-Match': '"1"' },
      body: { name: { tr: 'A Degisti' } },
    });
    expect(patchedSharedA.status).toBe(200);

    // Every K2 and K3 route addressing an ID of tenant B must return 404 NOT_FOUND.
    const matrix: ReadonlyArray<{
      readonly name: string;
      readonly method: string;
      readonly path: string;
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
    }> = [
      // K2 routes
      { name: 'GET brand B', method: 'GET', path: `brands/${brandB.id}` },
      {
        name: 'PATCH brand B',
        method: 'PATCH',
        path: `brands/${brandB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Hacked' },
      },
      {
        name: 'POST archive brand B',
        method: 'POST',
        path: `brands/${brandB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore brand B',
        method: 'POST',
        path: `brands/${brandB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST branch under brand B',
        method: 'POST',
        path: 'branches',
        body: {
          brandId: brandB.id,
          name: 'Injected',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      },
      { name: 'GET branch B', method: 'GET', path: `branches/${branchB.id}` },
      {
        name: 'PATCH branch B',
        method: 'PATCH',
        path: `branches/${branchB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Hacked' },
      },
      {
        name: 'POST archive branch B',
        method: 'POST',
        path: `branches/${branchB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore branch B',
        method: 'POST',
        path: `branches/${branchB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST area under branch B',
        method: 'POST',
        path: 'areas',
        body: { branchId: branchB.id, name: 'Injected' },
      },
      { name: 'GET area B', method: 'GET', path: `areas/${areaB.id}` },
      {
        name: 'PATCH area B',
        method: 'PATCH',
        path: `areas/${areaB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Hacked' },
      },
      {
        name: 'POST archive area B',
        method: 'POST',
        path: `areas/${areaB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore area B',
        method: 'POST',
        path: `areas/${areaB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST point under branch B',
        method: 'POST',
        path: 'points',
        body: { branchId: branchB.id, kind: 'TABLE', label: { tr: 'X' } },
      },
      {
        name: 'POST point under branch A with area B',
        method: 'POST',
        path: 'points',
        body: { branchId: tenantA.branchId, areaId: areaB.id, kind: 'TABLE', label: { tr: 'X' } },
      },
      { name: 'GET point B', method: 'GET', path: `points/${pointB.id}` },
      {
        name: 'PATCH point B',
        method: 'PATCH',
        path: `points/${pointB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { kind: 'ROOM' },
      },
      {
        name: 'PATCH point A into area B',
        method: 'PATCH',
        path: `points/${tenantA.pointId}`,
        headers: { 'If-Match': '"1"' },
        body: { areaId: areaB.id },
      },
      {
        name: 'POST archive point B',
        method: 'POST',
        path: `points/${pointB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore point B',
        method: 'POST',
        path: `points/${pointB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      { name: 'GET qr-links of point B', method: 'GET', path: `points/${pointB.id}/qr-links` },
      { name: 'POST qr-link on point B', method: 'POST', path: `points/${pointB.id}/qr-links` },
      {
        name: 'POST revoke qr-link B',
        method: 'POST',
        path: `qr-links/${qrB.id}/revoke`,
        headers: { 'If-Match': '"1"' },
      },
      { name: 'GET settings tenant B', method: 'GET', path: `settings/tenant/${tenantB.tenant}` },
      {
        name: 'PUT settings tenant B',
        method: 'PUT',
        path: `settings/tenant/${tenantB.tenant}`,
        headers: { 'If-Match': '"1"' },
        body: { service: { callWaiter: true } },
      },
      { name: 'GET settings branch B', method: 'GET', path: `settings/branch/${branchB.id}` },
      {
        name: 'PUT settings branch B',
        method: 'PUT',
        path: `settings/branch/${branchB.id}`,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: true } },
      },
      { name: 'GET settings area B', method: 'GET', path: `settings/area/${areaB.id}` },
      {
        name: 'PUT settings area B',
        method: 'PUT',
        path: `settings/area/${areaB.id}`,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: true } },
      },
      { name: 'GET settings point B', method: 'GET', path: `settings/point/${pointB.id}` },
      {
        name: 'PUT settings point B',
        method: 'PUT',
        path: `settings/point/${pointB.id}`,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: true } },
      },

      // K3 routes: products & option-group attachments
      { name: 'GET product B', method: 'GET', path: `products/${prodB.id}` },
      {
        name: 'PATCH product B',
        method: 'PATCH',
        path: `products/${prodB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { station: 'KITCHEN' },
      },
      {
        name: 'POST archive product B',
        method: 'POST',
        path: `products/${prodB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore product B',
        method: 'POST',
        path: `products/${prodB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'GET option-groups of product B',
        method: 'GET',
        path: `products/${prodB.id}/option-groups`,
      },
      {
        name: 'PUT option-groups of product B',
        method: 'PUT',
        path: `products/${prodB.id}/option-groups`,
        headers: { 'If-Match': '"1"' },
        body: { groupIds: [] },
      },
      {
        name: 'PUT option-groups of product A referencing group B',
        method: 'PUT',
        path: 'products/iced-latte/option-groups',
        headers: { 'If-Match': '"1"' },
        body: { groupIds: [groupB.id] },
      },

      // K3 routes: option-groups & choices
      { name: 'GET option-group B', method: 'GET', path: `option-groups/${groupB.id}` },
      {
        name: 'PATCH option-group B',
        method: 'PATCH',
        path: `option-groups/${groupB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { max: 2 },
      },
      {
        name: 'POST archive option-group B',
        method: 'POST',
        path: `option-groups/${groupB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore option-group B',
        method: 'POST',
        path: `option-groups/${groupB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'GET choices of group B',
        method: 'GET',
        path: `option-groups/${groupB.id}/choices`,
      },
      {
        name: 'POST choice under group B',
        method: 'POST',
        path: `option-groups/${groupB.id}/choices`,
        body: { name: { tr: 'X' } },
      },
      {
        name: 'POST choice under group A referencing product B',
        method: 'POST',
        path: `option-groups/${groupA.id}/choices`,
        body: { name: { tr: 'X' }, productId: prodB.id },
      },
      {
        name: 'PUT reorder choices of group B',
        method: 'PUT',
        path: `option-groups/${groupB.id}/choices/order`,
        body: { choiceIds: [choiceB.id] },
      },
      {
        name: 'GET choice B',
        method: 'GET',
        path: `option-groups/${groupB.id}/choices/${choiceB.id}`,
      },
      {
        name: 'PATCH choice B',
        method: 'PATCH',
        path: `option-groups/${groupB.id}/choices/${choiceB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { available: false },
      },
      {
        name: 'POST archive choice B',
        method: 'POST',
        path: `option-groups/${groupB.id}/choices/${choiceB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore choice B',
        method: 'POST',
        path: `option-groups/${groupB.id}/choices/${choiceB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },

      // K3 routes: menus, sections, items, overrides, bindings
      { name: 'GET menu B', method: 'GET', path: `menus/${menuB.id}` },
      {
        name: 'PATCH menu B',
        method: 'PATCH',
        path: `menus/${menuB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Hacked' },
      },
      {
        name: 'POST archive menu B',
        method: 'POST',
        path: `menus/${menuB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore menu B',
        method: 'POST',
        path: `menus/${menuB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      { name: 'GET sections of menu B', method: 'GET', path: `menus/${menuB.id}/sections` },
      {
        name: 'POST section under menu B',
        method: 'POST',
        path: `menus/${menuB.id}/sections`,
        body: { name: { tr: 'X' } },
      },
      {
        name: 'PUT reorder sections of menu B',
        method: 'PUT',
        path: `menus/${menuB.id}/sections/order`,
        body: { sectionIds: [secB.id] },
      },
      { name: 'GET section B', method: 'GET', path: `menus/${menuB.id}/sections/${secB.id}` },
      {
        name: 'PATCH section B',
        method: 'PATCH',
        path: `menus/${menuB.id}/sections/${secB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { name: { tr: 'Hacked' } },
      },
      {
        name: 'POST archive section B',
        method: 'POST',
        path: `menus/${menuB.id}/sections/${secB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore section B',
        method: 'POST',
        path: `menus/${menuB.id}/sections/${secB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'GET items of section B',
        method: 'GET',
        path: `menus/${menuB.id}/sections/${secB.id}/items`,
      },
      {
        name: 'POST item under section B',
        method: 'POST',
        path: `menus/${menuB.id}/sections/${secB.id}/items`,
        body: { productId: 'iced-latte', priceMinor: 10000 },
      },
      {
        name: 'POST item under menu A referencing product B',
        method: 'POST',
        path: `menus/${tenantA.menuId}/sections/kahve/items`,
        body: { productId: prodB.id, priceMinor: 10000 },
      },
      {
        name: 'PUT reorder items of section B',
        method: 'PUT',
        path: `menus/${menuB.id}/sections/${secB.id}/items/order`,
        body: { productIds: [prodB.id] },
      },
      { name: 'GET item B', method: 'GET', path: `menus/${menuB.id}/items/${prodB.id}` },
      {
        name: 'PATCH item B',
        method: 'PATCH',
        path: `menus/${menuB.id}/items/${prodB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { priceMinor: 1 },
      },
      {
        name: 'POST archive item B',
        method: 'POST',
        path: `menus/${menuB.id}/items/${prodB.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'POST restore item B',
        method: 'POST',
        path: `menus/${menuB.id}/items/${prodB.id}/restore`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'GET choice overrides of menu B',
        method: 'GET',
        path: `menus/${menuB.id}/choice-overrides`,
      },
      {
        name: 'GET choice override B',
        method: 'GET',
        path: `menus/${menuB.id}/choice-overrides/${groupB.id}/${choiceB.id}`,
      },
      {
        name: 'PUT choice override on menu B',
        method: 'PUT',
        path: `menus/${menuB.id}/choice-overrides/${groupB.id}/${choiceB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { available: true },
      },
      {
        name: 'PUT choice override on menu A referencing choice B',
        method: 'PUT',
        path: `menus/${tenantA.menuId}/choice-overrides/${groupB.id}/${choiceB.id}`,
        headers: { 'If-Match': '"0"' },
        body: { available: false },
      },
      {
        name: 'DELETE choice override B',
        method: 'DELETE',
        path: `menus/${menuB.id}/choice-overrides/${groupB.id}/${choiceB.id}`,
        headers: { 'If-Match': '"1"' },
      },
      { name: 'GET menu binding B', method: 'GET', path: `menu-bindings/branch/${branchB.id}` },
      {
        name: 'PUT menu binding on branch B',
        method: 'PUT',
        path: `menu-bindings/branch/${branchB.id}`,
        headers: { 'If-Match': '"1"' },
        body: { menuId: tenantA.menuId },
      },
      {
        name: 'PUT menu binding on branch A referencing menu B',
        method: 'PUT',
        path: `menu-bindings/branch/${tenantA.branchId}`,
        headers: { 'If-Match': '"1"' },
        body: { menuId: menuB.id },
      },
      {
        name: 'DELETE menu binding B',
        method: 'DELETE',
        path: `menu-bindings/branch/${branchB.id}`,
        headers: { 'If-Match': '"1"' },
      },
    ];

    for (const entry of matrix) {
      const res = await adminCall(api, entry.method, entry.path, {
        cookie: cookieA,
        body: entry.body,
        headers: entry.headers,
      });
      expect({ case: entry.name, status: res.status, message: res.data?.message }).toEqual({
        case: entry.name,
        status: 404,
        message: 'NOT_FOUND',
      });
    }

    // Filtered list endpoints with Tenant B's ids leak zero rows.
    for (const path of [
      `branches?brandId=${brandB.id}`,
      `areas?branchId=${branchB.id}`,
      `points?branchId=${branchB.id}`,
      `points?areaId=${areaB.id}`,
      `menu-bindings?menuId=${menuB.id}`,
      `menu-bindings?scope=branch&scopeId=${branchB.id}`,
      `audit?entity=brands&entityId=${brandB.id}`,
      `audit?actorId=${ownerB.id}`,
    ]) {
      const listRes = await adminCall(api, 'GET', path, { cookie: cookieA });
      expect(listRes.status).toBe(200);
      expect(listRes.data.items).toEqual([]);
    }

    // Unfiltered audit log for tenant A never contains any entity or actor from tenant B.
    const auditA = await adminCall(api, 'GET', 'audit?limit=100', { cookie: cookieA });
    expect(auditA.status).toBe(200);
    const auditAText = JSON.stringify(auditA.data.items);
    for (const bId of [
      brandB.id,
      branchB.id,
      areaB.id,
      pointB.id,
      qrB.id,
      prodB.id,
      menuB.id,
      ownerB.id,
    ]) {
      expect(auditAText).not.toContain(bId);
    }

    // Tenant B's database state is byte-for-byte unchanged across all K2 + K3 tables.
    const afterB = await snapshotTenantMenu(su, tenantB.tenant);
    expect(afterB).toBe(beforeB);
  });

  it('refuses every state-changing K2 + K3 route from ROUTES when panel header is missing or Origin is wrong', async () => {
    const writes = SERVED_ROUTES.filter(
      (r) =>
        r.route.startsWith(ADMIN_PREFIX) &&
        !r.route.startsWith('/v1/admin/auth/') &&
        !SAFE_METHODS.has(r.verb),
    );
    // 19 K2 write routes + 32 K3 write routes + 5 K4 write routes (staff, invitations and
    // joining; the unauthenticated K4 steps live under /v1/admin/auth/, admin-staff.test.ts) = 56.
    expect(writes.length).toBe(56);

    for (const { verb, route } of writes) {
      const path = route
        .slice(ADMIN_PREFIX.length)
        .replace(':scope', 'branch')
        .replace(':menuId', randomUUID())
        .replace(':sectionId', 'sec')
        .replace(':productId', 'prod')
        .replace(':groupId', 'grp')
        .replace(':choiceId', 'ch')
        .replace(':id', randomUUID());

      const noHeader = await adminCall(api, verb, path, {
        headers: { Origin: PANEL_ORIGIN, 'X-QR-Panel': '' },
      });
      expect({ verb, route, status: noHeader.status, message: noHeader.data?.message }).toEqual({
        verb,
        route,
        status: 403,
        message: 'ORIGIN_REFUSED',
      });

      const badOrigin = await adminCall(api, verb, path, {
        headers: { Origin: 'https://evil.example', 'X-QR-Panel': '1' },
      });
      expect({ verb, route, status: badOrigin.status, message: badOrigin.data?.message }).toEqual({
        verb,
        route,
        status: 403,
        message: 'ORIGIN_REFUSED',
      });
    }
  });
});
