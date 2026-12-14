import { createHash, randomUUID } from 'node:crypto';
import { isQrToken } from '@qr/database';
import { describe, expect, it } from 'vitest';
import {
  addMembership,
  adminCall,
  auditRows,
  createMember,
  createOwner,
  loginStaff,
  settingsHistoryRows,
  snapshotTenantK2,
  useAdminApi,
} from './admin-support.js';
import { client, fixture } from './support.js';

const { api, su } = useAdminApi();

describe('QR link management', () => {
  it('issues a 128-bit token once (no-store), hides token material on list, and revokes guest access', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token: cookie } = await loginStaff(api, boss);
    const guestApi = client(api);

    const created = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, { cookie });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect(created.headers.get('etag')).toBe('"1"');
    expect(created.data).toMatchObject({
      pointId: fx.pointId,
      state: 'ACTIVE',
      revokedAt: null,
      version: 1,
    });
    const qrToken = created.data.token as string;
    const linkId = created.data.id as string;
    expect(isQrToken(qrToken)).toBe(true);

    // Guest API resolves the newly issued QR token.
    const guestMenuBefore = await guestApi.request(qrToken, 'menu');
    expect(guestMenuBefore.status).toBe(200);

    // Listing never contains the raw token or its SHA-256 hash (hex or base64).
    const listed = await adminCall(api, 'GET', `points/${fx.pointId}/qr-links`, { cookie });
    expect(listed.status).toBe(200);
    const hashBuf = createHash('sha256').update(qrToken, 'utf8').digest();
    for (const secret of [
      qrToken,
      hashBuf.toString('hex'),
      hashBuf.toString('base64'),
      hashBuf.toString('base64url'),
    ]) {
      expect(listed.text).not.toContain(secret);
    }
    const found = listed.data.items.find((item: { id: string }) => item.id === linkId);
    expect(found).toEqual({
      id: linkId,
      pointId: fx.pointId,
      state: 'ACTIVE',
      createdAt: created.data.createdAt,
      revokedAt: null,
      version: 1,
    });

    // Missing If-Match -> 428; stale If-Match -> 412.
    expect(await adminCall(api, 'POST', `qr-links/${linkId}/revoke`, { cookie })).toMatchObject({
      status: 428,
      data: { message: 'PRECONDITION_REQUIRED' },
    });
    expect(
      await adminCall(api, 'POST', `qr-links/${linkId}/revoke`, {
        cookie,
        headers: { 'If-Match': '"9"' },
      }),
    ).toMatchObject({ status: 412, data: { message: 'VERSION_MISMATCH' } });

    // Revoke succeeds with current ETag.
    const revoked = await adminCall(api, 'POST', `qr-links/${linkId}/revoke`, {
      cookie,
      headers: { 'If-Match': '"1"' },
    });
    expect(revoked.status).toBe(200);
    expect(revoked.headers.get('etag')).toBe('"2"');
    expect(revoked.data).toMatchObject({
      id: linkId,
      state: 'REVOKED',
      revokedAt: expect.any(String),
      version: 2,
    });

    // Double revoke -> 409 CONFLICT.
    expect(
      await adminCall(api, 'POST', `qr-links/${linkId}/revoke`, {
        cookie,
        headers: { 'If-Match': '"2"' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'CONFLICT' } });

    // Revoked token is immediately rejected by the guest API with 404 UNKNOWN_POINT.
    const guestMenuAfter = await guestApi.request(qrToken, 'menu');
    expect(guestMenuAfter).toMatchObject({
      status: 404,
      data: { statusCode: 404, message: 'UNKNOWN_POINT' },
    });

    // Audit trail has create and revoke rows, never containing token material.
    const trail = await auditRows(su, fx.tenant, 'qr_links', linkId);
    expect(trail).toHaveLength(2);
    expect(trail[0]).toMatchObject({ actor_id: boss.id, action: 'INSERT' });
    expect(trail[1]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: { revoked_at: null, version: 1 },
      after: { revoked_at: expect.any(String), version: 2 },
    });
    expect(JSON.stringify(trail)).not.toContain(qrToken);
    expect(JSON.stringify(trail)).not.toContain(hashBuf.toString('hex'));
  });

  it('enforces permissions and error handling on QR link routes', async () => {
    const fx = await fixture(api);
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

    const link = (
      await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, { cookie: bossLogin.token })
    ).data;

    // Unauthenticated & no tenant
    for (const [method, path, headers] of [
      ['GET', `points/${fx.pointId}/qr-links`, undefined],
      ['POST', `points/${fx.pointId}/qr-links`, undefined],
      ['POST', `qr-links/${link.id}/revoke`, { 'If-Match': '"1"' }],
    ] as const) {
      expect((await adminCall(api, method, path, { headers })).status).toBe(401);
      expect(
        await adminCall(api, method, path, { cookie: noTenantLogin.token, headers }),
      ).toMatchObject({ status: 403, data: { message: 'TENANT_REQUIRED' } });
    }

    // STAFF can list but cannot create or revoke.
    const before = await snapshotTenantK2(su, fx.tenant);
    expect(
      (await adminCall(api, 'GET', `points/${fx.pointId}/qr-links`, { cookie: staffLogin.token }))
        .status,
    ).toBe(200);
    expect(
      await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, { cookie: staffLogin.token }),
    ).toMatchObject({ status: 403, data: { message: 'PERMISSION_DENIED' } });
    expect(
      await adminCall(api, 'POST', `qr-links/${link.id}/revoke`, {
        cookie: staffLogin.token,
        headers: { 'If-Match': '"1"' },
      }),
    ).toMatchObject({ status: 403, data: { message: 'PERMISSION_DENIED' } });
    expect(await snapshotTenantK2(su, fx.tenant)).toBe(before);

    // MANAGER can create and revoke.
    const mgrLink = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, {
      cookie: managerLogin.token,
    });
    expect(mgrLink.status).toBe(201);
    expect(
      (
        await adminCall(api, 'POST', `qr-links/${mgrLink.data.id}/revoke`, {
          cookie: managerLogin.token,
          headers: { 'If-Match': '"1"' },
        })
      ).status,
    ).toBe(200);

    // Malformed & unknown ids
    expect(
      (await adminCall(api, 'GET', 'points/not-a-uuid/qr-links', { cookie: bossLogin.token }))
        .status,
    ).toBe(400);
    expect(
      (await adminCall(api, 'GET', `points/${randomUUID()}/qr-links`, { cookie: bossLogin.token }))
        .status,
    ).toBe(404);
    expect(
      (
        await adminCall(api, 'POST', `qr-links/${randomUUID()}/revoke`, {
          cookie: bossLogin.token,
          headers: { 'If-Match': '"1"' },
        })
      ).status,
    ).toBe(404);
  });
});

describe('settings management', () => {
  it('resolves inherited effective settings, validates documents, writes settings_history with actor, and enforces If-Match', async () => {
    const fx = await fixture(api, { methods: ['ONLINE', 'PAY_LATER'] });
    const boss = await createOwner(api, fx.tenant);
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    const { token: ownerCookie } = await loginStaff(api, boss);
    const { token: managerCookie } = await loginStaff(api, manager);

    // Tenant already has version 1 from fixture; branch/area/point have no document yet (version 0).
    const tenantGet = await adminCall(api, 'GET', `settings/tenant/${fx.tenant}`, {
      cookie: ownerCookie,
    });
    expect(tenantGet.status).toBe(200);
    expect(tenantGet.headers.get('etag')).toBe('"1"');
    expect(tenantGet.data).toMatchObject({
      scope: 'tenant',
      id: fx.tenant,
      version: 1,
      effective: { payment: { methods: ['ONLINE', 'PAY_LATER'] } },
    });

    // Update tenant settings with spendLimitMinor and visit mode.
    const tenantPut = await adminCall(api, 'PUT', `settings/tenant/${fx.tenant}`, {
      cookie: ownerCookie,
      headers: { 'If-Match': '"1"' },
      body: {
        ordering: { enabled: true, notes: true, spendLimitMinor: 50000 },
        payment: { methods: ['ONLINE', 'PAY_LATER'] },
        visit: { mode: 'STAFF', idleMinutes: 60 },
      },
    });
    expect(tenantPut.status).toBe(200);
    expect(tenantPut.headers.get('etag')).toBe('"2"');
    expect(tenantPut.data.version).toBe(2);

    // Branch has no document yet -> version 0 and inherits from tenant.
    const branchGet = await adminCall(api, 'GET', `settings/branch/${fx.branchId}`, {
      cookie: managerCookie,
    });
    expect(branchGet.status).toBe(200);
    expect(branchGet.headers.get('etag')).toBe('"0"');
    expect(branchGet.data).toMatchObject({
      scope: 'branch',
      id: fx.branchId,
      version: 0,
      document: {},
      effective: {
        ordering: { spendLimitMinor: 50000, notes: true },
        payment: { methods: ['ONLINE', 'PAY_LATER'] },
        visit: { mode: 'STAFF', idleMinutes: 60 },
      },
    });

    // First write on branch uses If-Match: "0" and narrows payment methods + sets visit mode AUTO.
    const branchPut = await adminCall(api, 'PUT', `settings/branch/${fx.branchId}`, {
      cookie: managerCookie,
      headers: { 'If-Match': '"0"' },
      body: {
        payment: { methods: ['PAY_LATER'] },
        visit: { mode: 'AUTO', idleMinutes: 30 },
      },
    });
    expect(branchPut.status).toBe(200);
    expect(branchPut.headers.get('etag')).toBe('"1"');
    expect(branchPut.data.version).toBe(1);

    // Area narrows spendLimitMinor further; point inherits everything cleanly.
    const areaPut = await adminCall(api, 'PUT', `settings/area/${fx.areaId}`, {
      cookie: managerCookie,
      headers: { 'If-Match': '"0"' },
      body: { ordering: { spendLimitMinor: 30000, notes: false } },
    });
    expect(areaPut.status).toBe(200);

    const pointGet = await adminCall(api, 'GET', `settings/point/${fx.pointId}`, {
      cookie: ownerCookie,
    });
    expect(pointGet.status).toBe(200);
    expect(pointGet.data.effective).toMatchObject({
      ordering: { enabled: true, notes: false, spendLimitMinor: 30000 },
      payment: { methods: ['PAY_LATER'] },
      visit: { mode: 'AUTO', idleMinutes: 30 },
    });

    // settings_history and audit_log recorded the acting staff user for branch write.
    const history = await settingsHistoryRows(su, fx.tenant, 'BRANCH', fx.branchId);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      version: 1,
      old_document: null,
      new_document: {
        payment: { methods: ['PAY_LATER'] },
        visit: { mode: 'AUTO', idleMinutes: 30 },
      },
      actor_id: manager.id,
    });
    const audit = await auditRows(su, fx.tenant, 'settings', `BRANCH:${fx.branchId}`);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: manager.id, action: 'INSERT' });

    // Invalid document -> 400 with field details.
    const invalidDoc = await adminCall(api, 'PUT', `settings/point/${fx.pointId}`, {
      cookie: ownerCookie,
      headers: { 'If-Match': '"0"' },
      body: {
        ordering: { enabled: 'yes', unknownKey: 1 },
        visit: { idleMinutes: 1 },
      },
    });
    expect(invalidDoc.status).toBe(400);
    expect(invalidDoc.data.message).toBe('INVALID_REQUEST');
    expect(invalidDoc.data.details.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'ordering.enabled' }),
        expect.objectContaining({ field: 'ordering.unknownKey' }),
        expect.objectContaining({ field: 'visit.idleMinutes' }),
      ]),
    );

    // Unsupported brand scope (schema gap) -> 400 with scope field detail.
    const brandScope = await adminCall(api, 'GET', `settings/brand/${randomUUID()}`, {
      cookie: ownerCookie,
    });
    expect(brandScope).toMatchObject({
      status: 400,
      data: {
        message: 'INVALID_REQUEST',
        details: { fields: [expect.objectContaining({ field: 'scope' })] },
      },
    });

    // Policy violation: point trying to widen parent payment methods or raise parent spend limit -> 422.
    const widens = await adminCall(api, 'PUT', `settings/point/${fx.pointId}`, {
      cookie: ownerCookie,
      headers: { 'If-Match': '"0"' },
      body: { payment: { methods: ['ONLINE'] }, ordering: { spendLimitMinor: 99999 } },
    });
    expect(widens.status).toBe(422);
    expect(widens.data.message).toBe('SETTINGS_POLICY_VIOLATION');
    expect(widens.data.details.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'WIDENS_PARENT' }),
        expect.objectContaining({ code: 'RAISES_PARENT_LIMIT' }),
      ]),
    );

    // Missing If-Match -> 428; stale -> 412; concurrent PUTs -> [200, 412].
    expect(
      await adminCall(api, 'PUT', `settings/branch/${fx.branchId}`, {
        cookie: ownerCookie,
        body: { service: { callWaiter: true } },
      }),
    ).toMatchObject({ status: 428, data: { message: 'PRECONDITION_REQUIRED' } });
    expect(
      await adminCall(api, 'PUT', `settings/branch/${fx.branchId}`, {
        cookie: ownerCookie,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: true } },
      }),
    ).toMatchObject({ status: 412, data: { message: 'VERSION_MISMATCH' } });

    const [c1, c2] = await Promise.all([
      adminCall(api, 'PUT', `settings/point/${fx.pointId}`, {
        cookie: ownerCookie,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: true } },
      }),
      adminCall(api, 'PUT', `settings/point/${fx.pointId}`, {
        cookie: ownerCookie,
        headers: { 'If-Match': '"0"' },
        body: { service: { callWaiter: false } },
      }),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 412]);
  });

  it('enforces permissions on settings routes (401, TENANT_REQUIRED, STAFF read-only, MANAGER write)', async () => {
    const fx = await fixture(api);
    const other = await fixture(api);
    const staff = await createMember(su, fx.tenant, 'STAFF');
    const multi = await createMember(su, fx.tenant, 'OWNER');
    await addMembership(su, other.tenant, multi.id, 'OWNER');

    const [staffLogin, noTenantLogin] = await Promise.all([
      loginStaff(api, staff),
      loginStaff(api, multi),
    ]);

    expect((await adminCall(api, 'GET', `settings/tenant/${fx.tenant}`)).status).toBe(401);
    expect(
      (
        await adminCall(api, 'PUT', `settings/tenant/${fx.tenant}`, {
          headers: { 'If-Match': '"1"' },
          body: {},
        })
      ).status,
    ).toBe(401);
    expect(
      await adminCall(api, 'GET', `settings/tenant/${fx.tenant}`, { cookie: noTenantLogin.token }),
    ).toMatchObject({ status: 403, data: { message: 'TENANT_REQUIRED' } });
    expect(
      await adminCall(api, 'PUT', `settings/tenant/${fx.tenant}`, {
        cookie: noTenantLogin.token,
        headers: { 'If-Match': '"1"' },
        body: {},
      }),
    ).toMatchObject({ status: 403, data: { message: 'TENANT_REQUIRED' } });

    const before = await snapshotTenantK2(su, fx.tenant);
    expect(
      (await adminCall(api, 'GET', `settings/tenant/${fx.tenant}`, { cookie: staffLogin.token }))
        .status,
    ).toBe(200);
    expect(
      await adminCall(api, 'PUT', `settings/tenant/${fx.tenant}`, {
        cookie: staffLogin.token,
        headers: { 'If-Match': '"1"' },
        body: { service: { callWaiter: true } },
      }),
    ).toMatchObject({ status: 403, data: { message: 'PERMISSION_DENIED' } });
    expect(await snapshotTenantK2(su, fx.tenant)).toBe(before);
  });
});
