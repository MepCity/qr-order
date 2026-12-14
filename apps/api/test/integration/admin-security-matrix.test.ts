import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SAFE_METHODS } from '../../src/admin/admin-http.js';
import { ADMIN_PREFIX, SERVED_ROUTES } from '../../src/http.js';
import {
  ADMIN_ROUTE_CASES,
  ROLES,
  caseOf,
  isWrite,
  makeTenant,
  memberOf,
  memberOfTwo,
  methodOf,
  servedAdminRoutes,
  snapshotTenant,
  type Actor,
  type Prepared,
  type Role,
} from './admin-route-matrix.js';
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

const routes = servedAdminRoutes();

const send = async (actor: Actor | undefined, key: string, prepared: Prepared) => {
  if (caseOf(key).streaming) {
    const controller = new AbortController();
    const headers: Record<string, string> = {
      Origin: PANEL_ORIGIN,
      'X-QR-Panel': '1',
      ...(actor?.cookie ? { Cookie: '__Host-qr-staff=' + actor.cookie } : {}),
      ...prepared.headers,
    };
    const r = await fetch(api.origin + '/v1/admin/' + prepared.path.replace(/^\/+/, ''), {
      method: methodOf(key),
      headers,
      signal: controller.signal,
    });
    if (r.status === 200) {
      expect(r.headers.get('content-type')).toContain('text/event-stream');
      expect(r.headers.get('cache-control')).toBe('no-store, no-transform');
      expect(r.headers.get('x-accel-buffering')).toBe('no');
      controller.abort();
      await r.body?.cancel().catch(() => {});
      return { status: r.status, headers: r.headers, text: '', data: undefined };
    }
    const text = await r.text();
    return {
      status: r.status,
      headers: r.headers,
      text,
      data: text ? JSON.parse(text) : undefined,
    };
  }
  return adminCall(api, methodOf(key), prepared.path, {
    cookie: actor?.cookie,
    body: prepared.body,
    headers: prepared.headers,
  });
};

describe('admin route matrix (admin-route-matrix.ts)', () => {
  it('has exactly one entry per served admin route, a trail for every write and a reason for every exemption', () => {
    expect(routes.length).toBeGreaterThan(80);
    // Missing entries (a new route) and stale ones (a removed route) both fail here.
    expect(Object.keys(ADMIN_ROUTE_CASES).sort()).toEqual([...routes].sort());
    for (const key of routes) {
      const c = caseOf(key);
      if (c.access.kind === 'anonymous' || c.access.kind === 'session') {
        expect({ key, reason: c.access.reason.length > 0 }).toEqual({ key, reason: true });
        const ownAct =
          key.includes(' /v1/admin/auth/') || key === 'POST /v1/admin/invitations/join';
        expect({ key, ownAct }).toEqual({ key, ownAct: true });
      }
      if (c.crossTenant.kind === 'own-tenant' || c.crossTenant.kind === 'not-tenant-bound')
        expect({ key, reason: c.crossTenant.reason.length > 0 }).toEqual({ key, reason: true });
      expect({ key, trail: c.trail !== undefined }).toEqual({ key, trail: isWrite(key) });
      if (c.trail && !c.trail.audit && !c.trail.authEvents)
        expect({ key, reason: (c.trail.none ?? '').length > 0 }).toEqual({ key, reason: true });
    }
  });

  it('answers tenant A’s session on every route with tenant B’s resources by the uniform refusal, and leaves tenant B unchanged', async () => {
    const a = await makeTenant(api, su);
    const b = await makeTenant(api, su);
    // Every request is built in tenant B first; then tenant B is frozen and A sends them all.
    const requests: { key: string; prepared: Prepared }[] = [];
    for (const key of routes) {
      const { crossTenant } = caseOf(key);
      if (crossTenant.kind === 'not-tenant-bound') continue;
      requests.push({ key, prepared: await caseOf(key).prepare(b, b.owner) });
    }
    expect(requests.length).toBeGreaterThan(70);
    const before = await snapshotTenant(su, b.fx.tenant, b.users);
    for (const { key, prepared } of requests) {
      const c = caseOf(key);
      const r = await send(a.owner, key, prepared);
      if (c.crossTenant.kind === 'refused') {
        expect({ key, status: r.status, message: r.data?.message }).toEqual({
          key,
          status: 404,
          message: 'NOT_FOUND',
        });
      } else if (c.crossTenant.kind === 'list') {
        expect({ key, status: r.status }).toEqual({ key, status: 200 });
        for (const id of b.ids)
          expect({ key, leaks: r.text.includes(id) ? id : null }).toEqual({ key, leaks: null });
      } else {
        // Names nothing of tenant B: it acts in A's own tenant.
        const own = c.crossTenant.kind === 'own-tenant' ? c.crossTenant.status?.code : undefined;
        expect({ key, status: r.status }).toEqual({ key, status: own ?? c.ok });
      }
    }
    expect(await snapshotTenant(su, b.fx.tenant, b.users)).toBe(before);
  }, 60_000);

  it('gives each role exactly what the matrix grants on every route; refusals change nothing', async () => {
    const t = await makeTenant(api, su);
    const actors: Record<Role, Actor> = {
      OWNER: await memberOf(t, 'OWNER'),
      MANAGER: await memberOf(t, 'MANAGER'),
      STAFF: await memberOf(t, 'STAFF'),
    };
    const noTenant = await memberOfTwo(t);
    const frozen = () => snapshotTenant(su, t.fx.tenant, t.users);
    let checked = 0;
    for (const key of routes) {
      const c = caseOf(key);
      // Anonymous routes take no session: admin-auth.test.ts and admin-staff.test.ts cover them.
      if (c.access.kind === 'anonymous') continue;

      // No session: 401, unless the route says otherwise.
      const anonymous = await send(undefined, key, await c.prepare(t, t.owner));
      expect({ key, status: anonymous.status }).toEqual({
        key,
        status: c.noSession?.status ?? 401,
      });

      if (c.access.kind === 'session') {
        // Any role, acting on a fresh account of its own (these routes end sessions, change
        // passwords, join tenants).
        for (const role of ROLES) {
          const actor = await memberOf(t, role);
          const r = await send(actor, key, await c.prepare(t, actor));
          expect({ key, role, status: r.status, text: r.status === c.ok ? '' : r.text }).toEqual({
            key,
            role,
            status: c.ok,
            text: '',
          });
          checked++;
        }
        continue;
      }

      // A session without a selected tenant: 403 TENANT_REQUIRED.
      {
        const prepared = await c.prepare(t, noTenant);
        const before = isWrite(key) ? await frozen() : '';
        const r = await send(noTenant, key, prepared);
        expect({ key, status: r.status, message: r.data?.message }).toEqual({
          key,
          status: 403,
          message: 'TENANT_REQUIRED',
        });
        if (isWrite(key)) expect({ key, state: await frozen() }).toEqual({ key, state: before });
      }

      for (const role of ROLES) {
        const actor = actors[role];
        const prepared = await c.prepare(t, actor);
        if (c.access.roles.includes(role)) {
          const r = await send(actor, key, prepared);
          expect({ key, role, status: r.status, text: r.status === c.ok ? '' : r.text }).toEqual({
            key,
            role,
            status: c.ok,
            text: '',
          });
        } else {
          const before = isWrite(key) ? await frozen() : '';
          const r = await send(actor, key, prepared);
          expect({ key, role, status: r.status, message: r.data?.message }).toEqual({
            key,
            role,
            status: 403,
            message: 'PERMISSION_DENIED',
          });
          if (isWrite(key))
            expect({ key, role, state: await frozen() }).toEqual({ key, role, state: before });
        }
        checked++;
      }
    }
    expect(checked).toBe(
      routes.filter((key) => caseOf(key).access.kind !== 'anonymous').length * ROLES.length,
    );
  }, 120_000);
});

describe('K2 + K3 security matrices', () => {
  it('blocks cross-tenant requests that mix both tenants’ resources with 404 and leaves tenant B byte-for-byte unchanged', async () => {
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
      // Requests that mix tenant A's resources with tenant B's. Every route's own request on
      // tenant B's resources is generated from admin-route-matrix.ts (the test below).
      {
        name: 'POST point under branch A with area B',
        method: 'POST',
        path: 'points',
        body: { branchId: tenantA.branchId, areaId: areaB.id, kind: 'TABLE', label: { tr: 'X' } },
      },
      {
        name: 'PATCH point A into area B',
        method: 'PATCH',
        path: `points/${tenantA.pointId}`,
        headers: { 'If-Match': '"1"' },
        body: { areaId: areaB.id },
      },
      { name: 'GET settings tenant B', method: 'GET', path: `settings/tenant/${tenantB.tenant}` },
      {
        name: 'PUT settings tenant B',
        method: 'PUT',
        path: `settings/tenant/${tenantB.tenant}`,
        headers: { 'If-Match': '"1"' },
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
      { name: 'GET qr-links of point B', method: 'GET', path: `points/${pointB.id}/qr-links` },
      {
        name: 'POST revoke qr-link B',
        method: 'POST',
        path: `qr-links/${qrB.id}/revoke`,
        headers: { 'If-Match': '"1"' },
      },
      {
        name: 'PUT option-groups of product A referencing group B',
        method: 'PUT',
        path: 'products/iced-latte/option-groups',
        headers: { 'If-Match': '"1"' },
        body: { groupIds: [groupB.id] },
      },
      {
        name: 'POST choice under group A referencing product B',
        method: 'POST',
        path: `option-groups/${groupA.id}/choices`,
        body: { name: { tr: 'X' }, productId: prodB.id },
      },
      {
        name: 'POST item under section B of a product A has too',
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
      {
        name: 'PUT the existing choice override on menu B',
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
    // 19 K2 + 32 K3 + 5 K4 + 20 E2 operations + 5 G2b payment write routes = 81.
    expect(writes.length).toBe(81);

    for (const { verb, route } of writes) {
      const path = route
        .slice(ADMIN_PREFIX.length)
        .replace(':scope', 'branch')
        .replace(':menuId', randomUUID())
        .replace(':sectionId', 'sec')
        .replace(':productId', 'prod')
        .replace(':groupId', 'grp')
        .replace(':choiceId', 'ch')
        .replace(':itemNo', '1')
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
