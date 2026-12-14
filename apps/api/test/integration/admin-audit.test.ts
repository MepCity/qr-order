import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  addMembership,
  adminCall,
  createMember,
  createOwner,
  loginStaff,
  readMail,
  useAdminApi,
} from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

interface AuditItem {
  id: string;
  occurredAt: string;
  actor: { id: string; displayName: string | null } | null;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  entity: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  correlationId: string | null;
}

const SECRET_KEY_PATTERN = /(token|hash|password|secret|verifier|salt)/i;

function collectObjectKeys(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      keys.push(k);
      collectObjectKeys(v, keys);
    }
  }
  return keys;
}

describe('GET /v1/admin/audit', () => {
  it('allows only OWNER with selected tenant; MANAGER and STAFF get 403', async () => {
    const fx = await fixture(api);
    const other = await fixture(api);
    const owner = await createOwner(api, fx.tenant);
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    const staff = await createMember(su, fx.tenant, 'STAFF');
    const multi = await createMember(su, fx.tenant, 'OWNER');
    await addMembership(su, other.tenant, multi.id, 'OWNER');

    const [ownerLogin, managerLogin, staffLogin, noTenantLogin] = await Promise.all([
      loginStaff(api, owner),
      loginStaff(api, manager),
      loginStaff(api, staff),
      loginStaff(api, multi),
    ]);

    expect((await adminCall(api, 'GET', 'audit')).status).toBe(401);
    expect(await adminCall(api, 'GET', 'audit', { cookie: noTenantLogin.token })).toMatchObject({
      status: 403,
      data: { message: 'TENANT_REQUIRED' },
    });
    expect(await adminCall(api, 'GET', 'audit', { cookie: managerLogin.token })).toMatchObject({
      status: 403,
      data: { message: 'PERMISSION_DENIED' },
    });
    expect(await adminCall(api, 'GET', 'audit', { cookie: staffLogin.token })).toMatchObject({
      status: 403,
      data: { message: 'PERMISSION_DENIED' },
    });

    const ok = await adminCall(api, 'GET', 'audit', { cookie: ownerLogin.token });
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.data.items)).toBe(true);
  });

  it('returns own tenant writes newest-first with actor display names, filters, stable pagination, and zero secrets', async () => {
    const fx = await fixture(api);
    const owner = await createOwner(api, fx.tenant);
    const manager = await createMember(su, fx.tenant, 'MANAGER');
    const { token: ownerCookie } = await loginStaff(api, owner);
    const { token: managerCookie } = await loginStaff(api, manager);

    const startedAt = new Date(Date.now() - 1000).toISOString();

    const brand = await adminCall(api, 'POST', 'brands', {
      cookie: ownerCookie,
      headers: { 'X-Request-Id': 'audit-req-brand-1' },
      body: { name: 'Audit Brand' },
    });
    expect(brand.status).toBe(201);
    const brandId = brand.data.id as string;

    const patched = await adminCall(api, 'PATCH', `brands/${brandId}`, {
      cookie: managerCookie,
      headers: { 'If-Match': '"1"', 'X-Request-Id': 'audit-req-brand-2' },
      body: { name: 'Audit Brand Renamed' },
    });
    expect(patched.status).toBe(200);

    const qr = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, {
      cookie: ownerCookie,
    });
    expect(qr.status).toBe(201);
    const qrToken = qr.data.token as string;
    const qrHash = createHash('sha256').update(qrToken, 'utf8').digest('hex');

    const inviteEmail = `audit-inv-${randomUUID().slice(0, 8)}@example.com`;
    const inv = await adminCall(api, 'POST', 'invitations', {
      cookie: ownerCookie,
      body: { email: inviteEmail, role: 'STAFF' },
    });
    expect(inv.status).toBe(201);
    const invToken = (await readMail(inviteEmail, 'INVITATION'))!;
    const invHash = createHash('sha256').update(invToken, 'utf8').digest('hex');

    const endedAt = new Date(Date.now() + 1000).toISOString();

    // Paginate through all rows in small pages (limit=2) and check strict newest-first order with no dupes.
    const all: AuditItem[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
      const qs = new URLSearchParams({ limit: '2' });
      if (cursor) qs.set('cursor', cursor);
      const res = await adminCall(api, 'GET', `audit?${qs.toString()}`, { cookie: ownerCookie });
      expect(res.status).toBe(200);
      const items = res.data.items as AuditItem[];
      expect(items.length).toBeLessThanOrEqual(2);
      all.push(...items);
      cursor = res.data.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    const ids = all.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Strict descending (occurredAt, BigInt(id)) ordering.
    for (let i = 1; i < all.length; i++) {
      const prev = all[i - 1]!;
      const curr = all[i]!;
      const prevTime = Date.parse(prev.occurredAt);
      const currTime = Date.parse(curr.occurredAt);
      expect(
        prevTime > currTime || (prevTime === currTime && BigInt(prev.id) > BigInt(curr.id)),
      ).toBe(true);
    }

    // No secret-like keys or token/hash values appear anywhere in the audit log response.
    const allKeys = collectObjectKeys(all);
    expect(allKeys.filter((k) => SECRET_KEY_PATTERN.test(k))).toEqual([]);
    const rawJson = JSON.stringify(all);
    for (const secret of [qrToken, qrHash, invToken, invHash, owner.password, manager.password]) {
      expect(rawJson).not.toContain(secret);
    }

    // Filter by entity + entityId: sees UPDATE (newest) then INSERT with display names.
    const byBrand = await adminCall(api, 'GET', `audit?entity=brands&entityId=${brandId}`, {
      cookie: ownerCookie,
    });
    expect(byBrand.status).toBe(200);
    expect(byBrand.data.items).toHaveLength(2);
    expect(byBrand.data.items[0]).toMatchObject({
      action: 'UPDATE',
      entity: 'brands',
      entityId: brandId,
      actor: { id: manager.id, displayName: 'MANAGER' },
      correlationId: 'audit-req-brand-2',
      before: { name: 'Audit Brand', version: 1 },
      after: { name: 'Audit Brand Renamed', version: 2 },
    });
    expect(byBrand.data.items[1]).toMatchObject({
      action: 'INSERT',
      entity: 'brands',
      entityId: brandId,
      actor: { id: owner.id, displayName: 'Owner' },
      correlationId: 'audit-req-brand-1',
      before: null,
      after: expect.objectContaining({ id: brandId, name: 'Audit Brand' }),
    });

    // Filter by actorId + action + time range.
    const byManager = await adminCall(
      api,
      'GET',
      `audit?actorId=${manager.id}&action=UPDATE&from=${encodeURIComponent(startedAt)}&to=${encodeURIComponent(endedAt)}`,
      { cookie: ownerCookie },
    );
    expect(byManager.status).toBe(200);
    expect(byManager.data.items).toHaveLength(1);
    expect(byManager.data.items[0].entityId).toBe(brandId);

    // Revoking manager leaves their audit rows intact with actor.id preserved (displayName null).
    const revoked = await adminCall(api, 'POST', `staff/${manager.id}/revoke`, {
      cookie: ownerCookie,
      headers: { 'If-Match': '"1"' },
    });
    expect(revoked.status).toBe(204);
    const afterRevoke = await adminCall(api, 'GET', `audit?entity=brands&entityId=${brandId}`, {
      cookie: ownerCookie,
    });
    expect(afterRevoke.status).toBe(200);
    expect(afterRevoke.data.items[0].actor).toEqual({ id: manager.id, displayName: null });
  });

  it('rejects invalid filters, oversized ranges, and tampered cursors with 400', async () => {
    const fx = await fixture(api);
    const owner = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, owner);

    for (const qs of [
      'limit=0',
      'limit=101',
      'limit=abc',
      'entity=BadTable',
      'actorId=not-a-uuid',
      'action=DROP',
      'from=not-a-date',
      'from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z',
      'from=2026-01-01T00:00:00Z&to=2026-06-01T00:00:00Z',
      'cursor=tampered-cursor',
      'extra=1',
    ]) {
      const r = await adminCall(api, 'GET', `audit?${qs}`, { cookie: token });
      expect({ qs, status: r.status, code: r.data?.message }).toEqual({
        qs,
        status: 400,
        code: 'INVALID_REQUEST',
      });
    }
  });
});
