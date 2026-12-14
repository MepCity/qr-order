import { randomUUID } from 'node:crypto';
import { closeVisit, openVisit, withTenant } from '@qr/database';
import { describe, expect, it } from 'vitest';
import {
  addMembership,
  adminCall,
  auditRows,
  createMember,
  createOwner,
  loginStaff,
  snapshotTenantK2,
  useAdminApi,
} from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

describe('structure management (brands, branches, areas, points)', () => {
  it('supports full lifecycle CRUD, archive/restore, ETags and audit_log for all four resources', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    // 1. Brand create -> get -> patch -> archive -> restore
    const reqId = 'req-brand-create-1';
    const createdBrand = await adminCall(api, 'POST', 'brands', {
      cookie: token,
      headers: { 'X-Request-Id': reqId },
      body: { name: '  Luwi Reserve  ', theme: 'luwi-dark' },
    });
    expect(createdBrand.status).toBe(201);
    expect(createdBrand.headers.get('etag')).toBe('"1"');
    expect(createdBrand.data).toMatchObject({
      name: 'Luwi Reserve',
      theme: 'luwi-dark',
      version: 1,
      archivedAt: null,
    });
    const brandId = createdBrand.data.id as string;

    const gotBrand = await adminCall(api, 'GET', `brands/${brandId}`, { cookie: token });
    expect(gotBrand.status).toBe(200);
    expect(gotBrand.headers.get('etag')).toBe('"1"');
    expect(gotBrand.data).toEqual(createdBrand.data);

    const patchedBrand = await adminCall(api, 'PATCH', `brands/${brandId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Luwi Roastery' },
    });
    expect(patchedBrand.status).toBe(200);
    expect(patchedBrand.headers.get('etag')).toBe('"2"');
    expect(patchedBrand.data).toMatchObject({ name: 'Luwi Roastery', version: 2 });

    const archivedBrand = await adminCall(api, 'POST', `brands/${brandId}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(archivedBrand.status).toBe(200);
    expect(archivedBrand.headers.get('etag')).toBe('"3"');
    expect(archivedBrand.data.archivedAt).toEqual(expect.any(String));

    // Double archive -> 409 CONFLICT
    expect(
      (
        await adminCall(api, 'POST', `brands/${brandId}/archive`, {
          cookie: token,
          headers: { 'If-Match': '"3"' },
        })
      ).status,
    ).toBe(409);

    const restoredBrand = await adminCall(api, 'POST', `brands/${brandId}/restore`, {
      cookie: token,
      headers: { 'If-Match': '"3"' },
    });
    expect(restoredBrand.status).toBe(200);
    expect(restoredBrand.headers.get('etag')).toBe('"4"');
    expect(restoredBrand.data.archivedAt).toBeNull();

    // Restore non-archived -> 409 CONFLICT
    expect(
      (
        await adminCall(api, 'POST', `brands/${brandId}/restore`, {
          cookie: token,
          headers: { 'If-Match': '"4"' },
        })
      ).status,
    ).toBe(409);

    // Every write left exactly one audit_log row with actor, correlation_id and changed fields.
    const brandAudit = await auditRows(su, fx.tenant, 'brands', brandId);
    expect(brandAudit).toHaveLength(4);
    expect(brandAudit[0]).toMatchObject({
      actor_id: boss.id,
      action: 'INSERT',
      correlation_id: reqId,
      before: null,
      after: expect.objectContaining({ id: brandId, name: 'Luwi Reserve', theme: 'luwi-dark' }),
    });
    expect(brandAudit[1]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: { name: 'Luwi Reserve', version: 1 },
      after: { name: 'Luwi Roastery', version: 2 },
    });
    expect(brandAudit[2]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: { archived_at: null, version: 2 },
      after: { archived_at: expect.any(String), version: 3 },
    });
    expect(brandAudit[3]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: { archived_at: expect.any(String), version: 3 },
      after: { archived_at: null, version: 4 },
    });

    // 2. Branch create -> patch -> archive -> restore
    const createdBranch = await adminCall(api, 'POST', 'branches', {
      cookie: token,
      body: {
        brandId,
        name: 'Moda',
        currency: 'TRY',
        timeZone: 'Europe/Istanbul',
        locales: ['tr', 'en'],
        defaultLocale: 'tr',
      },
    });
    expect(createdBranch.status).toBe(201);
    expect(createdBranch.headers.get('etag')).toBe('"1"');
    const branchId = createdBranch.data.id as string;

    const patchedBranch = await adminCall(api, 'PATCH', `branches/${branchId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Moda Sahil', currency: 'EUR', defaultLocale: 'en' },
    });
    expect(patchedBranch.status).toBe(200);
    expect(patchedBranch.headers.get('etag')).toBe('"2"');
    expect(patchedBranch.data).toMatchObject({
      name: 'Moda Sahil',
      currency: 'EUR',
      defaultLocale: 'en',
      version: 2,
    });
    expect(await auditRows(su, fx.tenant, 'branches', branchId)).toHaveLength(2);

    const archivedBranch = await adminCall(api, 'POST', `branches/${branchId}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(archivedBranch.status).toBe(200);
    const restoredBranch = await adminCall(api, 'POST', `branches/${branchId}/restore`, {
      cookie: token,
      headers: { 'If-Match': '"3"' },
    });
    expect(restoredBranch.status).toBe(200);

    // 3. Area create -> patch -> archive -> restore
    const createdArea = await adminCall(api, 'POST', 'areas', {
      cookie: token,
      body: { branchId, name: 'Teras' },
    });
    expect(createdArea.status).toBe(201);
    const areaId = createdArea.data.id as string;
    const patchedArea = await adminCall(api, 'PATCH', `areas/${areaId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Ust Teras' },
    });
    expect(patchedArea.status).toBe(200);
    expect(patchedArea.data).toMatchObject({ name: 'Ust Teras', version: 2 });
    const areaAudit = await auditRows(su, fx.tenant, 'areas', areaId);
    expect(areaAudit).toHaveLength(2);
    expect(areaAudit[1]).toMatchObject({
      actor_id: boss.id,
      before: { name: 'Teras', version: 1 },
      after: { name: 'Ust Teras', version: 2 },
    });

    const archivedArea = await adminCall(api, 'POST', `areas/${areaId}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(archivedArea.status).toBe(200);
    const restoredArea = await adminCall(api, 'POST', `areas/${areaId}/restore`, {
      cookie: token,
      headers: { 'If-Match': '"3"' },
    });
    expect(restoredArea.status).toBe(200);

    // 4. Point create -> patch (assign/clear area, change kind & label) -> archive -> restore
    const createdPoint = await adminCall(api, 'POST', 'points', {
      cookie: token,
      body: {
        branchId,
        areaId,
        kind: 'TABLE',
        label: { tr: 'Masa 1', en: 'Table 1' },
      },
    });
    expect(createdPoint.status).toBe(201);
    const pointId = createdPoint.data.id as string;

    const patchedPoint = await adminCall(api, 'PATCH', `points/${pointId}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { areaId: null, kind: 'DESK', label: { tr: 'Bar 1' } },
    });
    expect(patchedPoint.status).toBe(200);
    expect(patchedPoint.data).toMatchObject({
      areaId: null,
      kind: 'DESK',
      label: { tr: 'Bar 1' },
      version: 2,
    });
    const pointAudit = await auditRows(su, fx.tenant, 'service_points', pointId);
    expect(pointAudit).toHaveLength(2);
    expect(pointAudit[1]).toMatchObject({
      actor_id: boss.id,
      before: expect.objectContaining({ area_id: areaId, kind: 'TABLE', version: 1 }),
      after: expect.objectContaining({ area_id: null, kind: 'DESK', version: 2 }),
    });

    const archivedPoint = await adminCall(api, 'POST', `points/${pointId}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(archivedPoint.status).toBe(200);
    const restoredPoint = await adminCall(api, 'POST', `points/${pointId}/restore`, {
      cookie: token,
      headers: { 'If-Match': '"3"' },
    });
    expect(restoredPoint.status).toBe(200);
  });

  it('enforces auth, selected tenant, STAFF read-only and MANAGER write permissions on all structure routes', async () => {
    const fx = await fixture(api);
    const other = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    const staff = await createMember(su, fx.tenant, 'STAFF');
    const multiTenant = await createMember(su, fx.tenant, 'OWNER');
    await addMembership(su, other.tenant, multiTenant.id, 'OWNER');

    const [bossLogin, managerLogin, staffLogin, noTenantLogin] = await Promise.all([
      loginStaff(api, boss),
      loginStaff(api, manager),
      loginStaff(api, staff),
      loginStaff(api, multiTenant),
    ]);

    const brand = (
      await adminCall(api, 'POST', 'brands', {
        cookie: bossLogin.token,
        body: { name: 'PermBrand' },
      })
    ).data;
    const branch = (
      await adminCall(api, 'POST', 'branches', {
        cookie: bossLogin.token,
        body: {
          brandId: brand.id,
          name: 'PermBranch',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      })
    ).data;
    const area = (
      await adminCall(api, 'POST', 'areas', {
        cookie: bossLogin.token,
        body: { branchId: branch.id, name: 'PermArea' },
      })
    ).data;
    const point = (
      await adminCall(api, 'POST', 'points', {
        cookie: bossLogin.token,
        body: { branchId: branch.id, areaId: area.id, kind: 'TABLE', label: { tr: 'P1' } },
      })
    ).data;

    const readRoutes = [
      'brands',
      `brands/${brand.id}`,
      'branches',
      `branches/${branch.id}`,
      'areas',
      `areas/${area.id}`,
      'points',
      `points/${point.id}`,
    ];
    for (const route of readRoutes) {
      expect((await adminCall(api, 'GET', route)).status).toBe(401);
      expect(await adminCall(api, 'GET', route, { cookie: noTenantLogin.token })).toMatchObject({
        status: 403,
        data: { message: 'TENANT_REQUIRED' },
      });
      expect((await adminCall(api, 'GET', route, { cookie: staffLogin.token })).status).toBe(200);
      expect((await adminCall(api, 'GET', route, { cookie: managerLogin.token })).status).toBe(200);
    }

    const writeCalls: Array<{
      method: string;
      path: string;
      body?: unknown;
      headers?: Record<string, string>;
    }> = [
      { method: 'POST', path: 'brands', body: { name: 'X' } },
      {
        method: 'PATCH',
        path: `brands/${brand.id}`,
        body: { name: 'X' },
        headers: { 'If-Match': '"1"' },
      },
      { method: 'POST', path: `brands/${brand.id}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `brands/${brand.id}/restore`, headers: { 'If-Match': '"1"' } },
      {
        method: 'POST',
        path: 'branches',
        body: {
          brandId: brand.id,
          name: 'X',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      },
      {
        method: 'PATCH',
        path: `branches/${branch.id}`,
        body: { name: 'X' },
        headers: { 'If-Match': '"1"' },
      },
      { method: 'POST', path: `branches/${branch.id}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `branches/${branch.id}/restore`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: 'areas', body: { branchId: branch.id, name: 'X' } },
      {
        method: 'PATCH',
        path: `areas/${area.id}`,
        body: { name: 'X' },
        headers: { 'If-Match': '"1"' },
      },
      { method: 'POST', path: `areas/${area.id}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `areas/${area.id}/restore`, headers: { 'If-Match': '"1"' } },
      {
        method: 'POST',
        path: 'points',
        body: { branchId: branch.id, kind: 'TABLE', label: { tr: 'X' } },
      },
      {
        method: 'PATCH',
        path: `points/${point.id}`,
        body: { kind: 'ROOM' },
        headers: { 'If-Match': '"1"' },
      },
      { method: 'POST', path: `points/${point.id}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `points/${point.id}/restore`, headers: { 'If-Match': '"1"' } },
    ];

    const beforeStaff = await snapshotTenantK2(su, fx.tenant);
    for (const c of writeCalls) {
      expect(
        (await adminCall(api, c.method, c.path, { body: c.body, headers: c.headers })).status,
      ).toBe(401);
      expect(
        await adminCall(api, c.method, c.path, {
          cookie: noTenantLogin.token,
          body: c.body,
          headers: c.headers,
        }),
      ).toMatchObject({ status: 403, data: { message: 'TENANT_REQUIRED' } });
      expect(
        await adminCall(api, c.method, c.path, {
          cookie: staffLogin.token,
          body: c.body,
          headers: c.headers,
        }),
      ).toMatchObject({ status: 403, data: { message: 'PERMISSION_DENIED' } });
    }
    expect(await snapshotTenantK2(su, fx.tenant)).toBe(beforeStaff);

    // MANAGER is allowed to create and update structure.
    const mgrBrand = await adminCall(api, 'POST', 'brands', {
      cookie: managerLogin.token,
      body: { name: 'MgrBrand' },
    });
    expect(mgrBrand.status).toBe(201);
    const mgrPatch = await adminCall(api, 'PATCH', `brands/${mgrBrand.data.id}`, {
      cookie: managerLogin.token,
      headers: { 'If-Match': '"1"' },
      body: { name: 'MgrBrand2' },
    });
    expect(mgrPatch.status).toBe(200);
  });

  it('enforces domain and database rules: BRAND_FIXED, BRANCH_FIXED, AREA_BRANCH_MISMATCH, CURRENCY_LOCKED', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    const b1 = (await adminCall(api, 'POST', 'brands', { cookie: token, body: { name: 'B1' } }))
      .data;
    const b2 = (await adminCall(api, 'POST', 'brands', { cookie: token, body: { name: 'B2' } }))
      .data;
    const br1 = (
      await adminCall(api, 'POST', 'branches', {
        cookie: token,
        body: {
          brandId: b1.id,
          name: 'Br1',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      })
    ).data;
    const br2 = (
      await adminCall(api, 'POST', 'branches', {
        cookie: token,
        body: {
          brandId: b2.id,
          name: 'Br2',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      })
    ).data;
    const a1 = (
      await adminCall(api, 'POST', 'areas', {
        cookie: token,
        body: { branchId: br1.id, name: 'A1' },
      })
    ).data;
    const a2 = (
      await adminCall(api, 'POST', 'areas', {
        cookie: token,
        body: { branchId: br2.id, name: 'A2' },
      })
    ).data;
    const p1 = (
      await adminCall(api, 'POST', 'points', {
        cookie: token,
        body: { branchId: br1.id, areaId: a1.id, kind: 'TABLE', label: { tr: 'M1' } },
      })
    ).data;

    // Branch cannot move to another brand
    expect(
      await adminCall(api, 'PATCH', `branches/${br1.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { brandId: b2.id, name: 'Moved' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'BRAND_FIXED' } });

    // Area cannot move to another branch
    expect(
      await adminCall(api, 'PATCH', `areas/${a1.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { branchId: br2.id, name: 'Moved' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'BRANCH_FIXED' } });

    // Point cannot move to another branch
    expect(
      await adminCall(api, 'PATCH', `points/${p1.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { branchId: br2.id },
      }),
    ).toMatchObject({ status: 409, data: { message: 'BRANCH_FIXED' } });

    // Point's area must be in its branch (create & patch)
    expect(
      await adminCall(api, 'POST', 'points', {
        cookie: token,
        body: { branchId: br1.id, areaId: a2.id, kind: 'TABLE', label: { tr: 'Wrong' } },
      }),
    ).toMatchObject({ status: 409, data: { message: 'AREA_BRANCH_MISMATCH' } });
    expect(
      await adminCall(api, 'PATCH', `points/${p1.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { areaId: a2.id },
      }),
    ).toMatchObject({ status: 409, data: { message: 'AREA_BRANCH_MISMATCH' } });

    // Branch currency cannot change while a visit is open (CURRENCY_LOCKED), succeeds after closing.
    const visitId = await withTenant(api.admin, fx.tenant, () =>
      openVisit(api.admin, fx.tenant, p1.id, 'STAFF'),
    );
    expect(
      await adminCall(api, 'PATCH', `branches/${br1.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { currency: 'USD' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'CURRENCY_LOCKED' } });

    await withTenant(api.admin, fx.tenant, () => closeVisit(api.admin, visitId));
    const afterClose = await adminCall(api, 'PATCH', `branches/${br1.id}`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { currency: 'USD' },
    });
    expect(afterClose).toMatchObject({ status: 200, data: { currency: 'USD', version: 2 } });
  });

  it('refuses archiving over an open visit (OPEN_VISITS) and anything live under an archived parent (PARENT_ARCHIVED)', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);
    const brandId = (await adminCall(api, 'GET', `branches/${fx.branchId}`, { cookie: token })).data
      .brandId as string;
    const ids = {
      points: fx.pointId,
      areas: fx.areaId,
      branches: fx.branchId,
      brands: brandId,
    } as const;
    /** POSTs archive or restore with the row's current ETag. */
    const toggle = async (
      resource: keyof typeof ids,
      id: string,
      action: 'archive' | 'restore',
    ) => {
      const current = await adminCall(api, 'GET', `${resource}/${id}`, { cookie: token });
      return adminCall(api, 'POST', `${resource}/${id}/${action}`, {
        cookie: token,
        headers: { 'If-Match': current.headers.get('etag') ?? '' },
      });
    };

    // The fixture's point has an open STAFF visit: no level above it can be archived.
    for (const resource of ['points', 'areas', 'branches', 'brands'] as const) {
      expect({ resource, ...(await toggle(resource, ids[resource], 'archive')) }).toMatchObject({
        resource,
        status: 409,
        data: { message: 'OPEN_VISITS' },
      });
    }
    await withTenant(api.admin, fx.tenant, () =>
      api.admin.query(
        'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE closed_at IS NULL',
      ),
    );

    // Area archived: no point is created in it, moved into it or restored under it.
    expect(await toggle('areas', ids.areas, 'archive')).toMatchObject({ status: 200 });
    expect(
      await adminCall(api, 'POST', 'points', {
        cookie: token,
        body: { branchId: fx.branchId, areaId: fx.areaId, kind: 'TABLE', label: { tr: 'Yeni' } },
      }),
    ).toMatchObject({ status: 409, data: { message: 'PARENT_ARCHIVED' } });
    const loose = (
      await adminCall(api, 'POST', 'points', {
        cookie: token,
        body: { branchId: fx.branchId, kind: 'TABLE', label: { tr: 'Bar' } },
      })
    ).data;
    expect(
      await adminCall(api, 'PATCH', `points/${loose.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { areaId: fx.areaId },
      }),
    ).toMatchObject({ status: 409, data: { message: 'PARENT_ARCHIVED' } });
    expect(await toggle('points', ids.points, 'archive')).toMatchObject({ status: 200 });
    expect(await toggle('points', ids.points, 'restore')).toMatchObject({
      status: 409,
      data: { message: 'PARENT_ARCHIVED' },
    });
    expect(await toggle('areas', ids.areas, 'restore')).toMatchObject({ status: 200 });
    expect(await toggle('points', ids.points, 'restore')).toMatchObject({ status: 200 });

    // Brand archived: no branch is created or restored under it, no area or point under its
    // branch.
    expect(await toggle('brands', ids.brands, 'archive')).toMatchObject({ status: 200 });
    for (const [resource, body] of [
      [
        'branches',
        {
          brandId,
          name: 'İkinci',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      ],
      ['areas', { branchId: fx.branchId, name: 'Teras' }],
      ['points', { branchId: fx.branchId, kind: 'TABLE', label: { tr: 'Teras 1' } }],
    ] as const) {
      expect({
        resource,
        ...(await adminCall(api, 'POST', resource, { cookie: token, body })),
      }).toMatchObject({ resource, status: 409, data: { message: 'PARENT_ARCHIVED' } });
    }
    expect(await toggle('branches', ids.branches, 'archive')).toMatchObject({ status: 200 });
    expect(await toggle('branches', ids.branches, 'restore')).toMatchObject({
      status: 409,
      data: { message: 'PARENT_ARCHIVED' },
    });
    expect(await toggle('brands', ids.brands, 'restore')).toMatchObject({ status: 200 });
    expect(await toggle('branches', ids.branches, 'restore')).toMatchObject({ status: 200 });

    // A visit opens again once the chain is live; then archiving is refused once more.
    await withTenant(api.admin, fx.tenant, () => openVisit(api.admin, fx.tenant, fx.pointId));
    expect(await toggle('brands', ids.brands, 'archive')).toMatchObject({
      status: 409,
      data: { message: 'OPEN_VISITS' },
    });
  });

  it('handles validation errors, missing/stale If-Match, unknown ids and malformed ids without 500s', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    const brand = (
      await adminCall(api, 'POST', 'brands', { cookie: token, body: { name: 'ValBrand' } })
    ).data;

    // Malformed id -> 400 with field detail
    expect(await adminCall(api, 'GET', 'brands/not-a-uuid', { cookie: token })).toMatchObject({
      status: 400,
      data: {
        message: 'INVALID_REQUEST',
        details: { fields: [{ field: 'id', reason: 'must be a UUID' }] },
      },
    });

    // Unknown valid UUID -> 404
    expect(await adminCall(api, 'GET', `brands/${randomUUID()}`, { cookie: token })).toMatchObject({
      status: 404,
      data: { message: 'NOT_FOUND' },
    });

    // Unknown fields (strict), wrong types, oversized strings, invalid IANA zone
    const badCreates = [
      { path: 'brands', body: { name: 'Ok', unknownField: 1 } },
      { path: 'brands', body: { name: '   ' } },
      { path: 'brands', body: { name: 'a'.repeat(251) } },
      { path: 'brands', body: { name: 123 } },
      { path: 'brands', body: { name: 'Ok', theme: 'UPPER_BAD' } },
      {
        path: 'branches',
        body: {
          brandId: brand.id,
          name: 'BadTZ',
          currency: 'TRY',
          timeZone: 'Not/A_Zone',
          locales: ['tr'],
          defaultLocale: 'tr',
        },
      },
      {
        path: 'branches',
        body: {
          brandId: brand.id,
          name: 'BadDef',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'en',
        },
      },
      {
        path: 'points',
        body: { branchId: fx.branchId, kind: 'TABLE', label: { bad_key: 'X' } },
      },
      {
        path: 'points',
        body: { branchId: fx.branchId, kind: 'UNKNOWN_KIND', label: { tr: 'X' } },
      },
    ];
    for (const req of badCreates) {
      const r = await adminCall(api, 'POST', req.path, { cookie: token, body: req.body });
      expect(r.status).toBe(400);
      expect(r.data.message).toBe('INVALID_REQUEST');
      expect(Array.isArray(r.data.details?.fields)).toBe(true);
      expect(r.data.details.fields.length).toBeGreaterThan(0);
    }

    // PATCH branch dropping current defaultLocale from locales -> 400 with field detail
    const branch = (
      await adminCall(api, 'POST', 'branches', {
        cookie: token,
        body: {
          brandId: brand.id,
          name: 'LocBranch',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr', 'en'],
          defaultLocale: 'tr',
        },
      })
    ).data;
    expect(
      await adminCall(api, 'PATCH', `branches/${branch.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { locales: ['en'] },
      }),
    ).toMatchObject({
      status: 400,
      data: {
        message: 'INVALID_REQUEST',
        details: { fields: [{ field: 'defaultLocale', reason: 'must be one of locales' }] },
      },
    });

    // Missing If-Match -> 428; malformed -> 400; stale -> 412
    expect(
      await adminCall(api, 'PATCH', `brands/${brand.id}`, {
        cookie: token,
        body: { name: 'NoHeader' },
      }),
    ).toMatchObject({ status: 428, data: { message: 'PRECONDITION_REQUIRED' } });
    expect(
      await adminCall(api, 'PATCH', `brands/${brand.id}`, {
        cookie: token,
        headers: { 'If-Match': 'W/"1"' },
        body: { name: 'WeakHeader' },
      }),
    ).toMatchObject({ status: 400, data: { message: 'INVALID_REQUEST' } });
    expect(
      await adminCall(api, 'PATCH', `brands/${brand.id}`, {
        cookie: token,
        headers: { 'If-Match': '"99"' },
        body: { name: 'StaleHeader' },
      }),
    ).toMatchObject({ status: 412, data: { message: 'VERSION_MISMATCH' } });
  });

  it('handles concurrent PATCHes with optimistic concurrency: exactly one 200 and one 412', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    const brand = (
      await adminCall(api, 'POST', 'brands', { cookie: token, body: { name: 'Race' } })
    ).data;
    const [r1, r2] = await Promise.all([
      adminCall(api, 'PATCH', `brands/${brand.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Winner A' },
      }),
      adminCall(api, 'PATCH', `brands/${brand.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { name: 'Winner B' },
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 412]);
  });

  it('supports Idempotency-Key on creates: same key returns one row, different body returns 409', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    const key = randomUUID();
    const first = await adminCall(api, 'POST', 'brands', {
      cookie: token,
      headers: { 'Idempotency-Key': key.toUpperCase() },
      body: { name: 'IdemBrand', theme: 'luwi' },
    });
    const replay = await adminCall(api, 'POST', 'brands', {
      cookie: token,
      headers: { 'Idempotency-Key': key.toLowerCase() },
      body: { name: 'IdemBrand', theme: 'luwi' },
    });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual(first.data);
    expect(await auditRows(su, fx.tenant, 'brands', first.data.id)).toHaveLength(1);

    const reused = await adminCall(api, 'POST', 'brands', {
      cookie: token,
      headers: { 'Idempotency-Key': key },
      body: { name: 'DifferentName', theme: 'luwi' },
    });
    expect(reused).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });

    // Also verify idempotency on points (canonical label key order is ignored).
    const pKey = randomUUID();
    const p1 = await adminCall(api, 'POST', 'points', {
      cookie: token,
      headers: { 'Idempotency-Key': pKey },
      body: {
        branchId: fx.branchId,
        areaId: fx.areaId,
        kind: 'TABLE',
        label: { tr: 'Masa 9', en: 'Table 9' },
      },
    });
    const p2 = await adminCall(api, 'POST', 'points', {
      cookie: token,
      headers: { 'Idempotency-Key': pKey },
      body: {
        branchId: fx.branchId,
        areaId: fx.areaId,
        kind: 'TABLE',
        label: { en: 'Table 9', tr: 'Masa 9' },
      },
    });
    expect(p1.status).toBe(201);
    expect(p2.data).toEqual(p1.data);
    expect(
      await adminCall(api, 'POST', 'points', {
        cookie: token,
        headers: { 'Idempotency-Key': pKey },
        body: {
          branchId: fx.branchId,
          areaId: fx.areaId,
          kind: 'ROOM',
          label: { tr: 'Masa 9', en: 'Table 9' },
        },
      }),
    ).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });
  });

  it('paginates stably with filters and archived modes, without duplicates or gaps when rows are inserted between pages', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    const createdIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await adminCall(api, 'POST', 'areas', {
        cookie: token,
        body: { branchId: fx.branchId, name: `Area ${i}` },
      });
      expect(r.status).toBe(201);
      createdIds.push(r.data.id);
    }
    // Archive one area to test archived=exclude|only|include.
    await adminCall(api, 'POST', `areas/${createdIds[2]}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
    });

    const page1 = await adminCall(api, 'GET', `areas?branchId=${fx.branchId}&limit=2`, {
      cookie: token,
    });
    expect(page1.status).toBe(200);
    expect(page1.data.items).toHaveLength(2);
    expect(page1.data.nextCursor).toEqual(expect.any(String));

    // Insert a brand-new row between pages.
    const midInsert = await adminCall(api, 'POST', 'areas', {
      cookie: token,
      body: { branchId: fx.branchId, name: 'MidInsert' },
    });
    expect(midInsert.status).toBe(201);

    const seen: string[] = page1.data.items.map((a: { id: string }) => a.id);
    let cursor: string | null = page1.data.nextCursor;
    while (cursor) {
      const page = await adminCall(
        api,
        'GET',
        `areas?branchId=${fx.branchId}&limit=2&cursor=${encodeURIComponent(cursor)}`,
        { cookie: token },
      );
      expect(page.status).toBe(200);
      seen.push(...page.data.items.map((a: { id: string }) => a.id));
      cursor = page.data.nextCursor;
    }

    // No duplicates, no gaps: fixture area + 4 active created + midInsert = 6 total; archived excluded.
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(6);
    expect(seen).not.toContain(createdIds[2]);
    expect(seen).toContain(midInsert.data.id);

    const onlyArchived = await adminCall(
      api,
      'GET',
      `areas?branchId=${fx.branchId}&archived=only`,
      { cookie: token },
    );
    expect(onlyArchived.data.items.map((a: { id: string }) => a.id)).toEqual([createdIds[2]]);

    const allIncluded = await adminCall(
      api,
      'GET',
      `areas?branchId=${fx.branchId}&archived=include`,
      { cookie: token },
    );
    expect(allIncluded.data.items).toHaveLength(7);
  });
});
