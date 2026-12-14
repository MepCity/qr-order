import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SAFE_METHODS } from '../../src/admin/admin-http.js';
import { ADMIN_PREFIX, SERVED_ROUTES } from '../../src/http.js';
import {
  PANEL_ORIGIN,
  adminCall,
  createOwner,
  loginStaff,
  snapshotTenantK2,
  useAdminApi,
} from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

describe('K2 security matrices', () => {
  it('blocks every cross-tenant read and write with 404 and leaves tenant B byte-for-byte unchanged', async () => {
    const tenantA = await fixture(api);
    const tenantB = await fixture(api);
    const ownerA = await createOwner(api, tenantA.tenant);
    const ownerB = await createOwner(api, tenantB.tenant);
    const { token: cookieA } = await loginStaff(api, ownerA);
    const { token: cookieB } = await loginStaff(api, ownerB);

    // Prepare every resource type in Tenant B (including an archived brand/branch/area/point and a QR link).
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

    const beforeB = await snapshotTenantK2(su, tenantB.tenant);

    // Every K2 route that addresses an ID of tenant B must return 404 NOT_FOUND.
    const matrix: ReadonlyArray<{
      readonly name: string;
      readonly method: string;
      readonly path: string;
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
    }> = [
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

    // Filtered list endpoints with Tenant B's parent ids leak zero rows.
    for (const path of [
      `branches?brandId=${brandB.id}`,
      `areas?branchId=${branchB.id}`,
      `points?branchId=${branchB.id}`,
      `points?areaId=${areaB.id}`,
    ]) {
      const listRes = await adminCall(api, 'GET', path, { cookie: cookieA });
      expect(listRes).toMatchObject({ status: 200, data: { items: [], nextCursor: null } });
    }

    // Tenant B's database state is byte-for-byte unchanged.
    const afterB = await snapshotTenantK2(su, tenantB.tenant);
    expect(afterB).toBe(beforeB);
  });

  it('refuses every state-changing K2 route from ROUTES when panel header is missing or Origin is wrong', async () => {
    const k2Writes = SERVED_ROUTES.filter(
      (r) =>
        r.route.startsWith(ADMIN_PREFIX) &&
        !r.route.startsWith('/v1/admin/auth/') &&
        !SAFE_METHODS.has(r.verb),
    );
    // 4 resources * (create, patch, archive, restore) + 2 qr writes + 1 settings put = 19 routes.
    expect(k2Writes.length).toBe(19);

    for (const { verb, route } of k2Writes) {
      const path = route
        .slice(ADMIN_PREFIX.length)
        .replace(':scope', 'tenant')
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
