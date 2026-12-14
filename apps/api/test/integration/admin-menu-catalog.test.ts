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
import { fixture } from './support.js';

const { api, su } = useAdminApi();

describe('K3 menu catalog (products, option groups, choices, product-group links)', () => {
  it('supports full CRUD, archive/restore, attachments, ETags and audit_log', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    // 1. Product create (explicit slug) -> get -> patch (including clearing description) -> archive -> restore
    const reqId = 'req-prod-create-1';
    const createdProd = await adminCall(api, 'POST', 'products', {
      cookie: token,
      headers: { 'X-Request-Id': reqId },
      body: {
        id: 'flat-white',
        name: { tr: '  Flat White ', en: 'Flat White' },
        description: { tr: 'Çift espresso ve mikro köpük' },
        taxRateBp: 1000,
        station: 'BAR',
      },
    });
    expect(createdProd.status).toBe(201);
    expect(createdProd.headers.get('etag')).toBe('"1"');
    expect(createdProd.data).toMatchObject({
      id: 'flat-white',
      name: { tr: 'Flat White', en: 'Flat White' },
      description: { tr: 'Çift espresso ve mikro köpük' },
      taxRateBp: 1000,
      station: 'BAR',
      version: 1,
      archivedAt: null,
    });

    const gotProd = await adminCall(api, 'GET', 'products/flat-white', { cookie: token });
    expect(gotProd.status).toBe(200);
    expect(gotProd.headers.get('etag')).toBe('"1"');
    // GET adds whether option groups let a guest order the product (no groups yet: yes).
    expect(gotProd.data).toEqual({ ...createdProd.data, orderable: true, unsatisfiedGroupIds: [] });

    const patchedProd = await adminCall(api, 'PATCH', 'products/flat-white', {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { description: null, taxRateBp: 2000, station: 'HOT_BAR' },
    });
    expect(patchedProd.status).toBe(200);
    expect(patchedProd.headers.get('etag')).toBe('"2"');
    expect(patchedProd.data).toMatchObject({
      description: null,
      taxRateBp: 2000,
      station: 'HOT_BAR',
      version: 2,
    });

    const archivedProd = await adminCall(api, 'POST', 'products/flat-white/archive', {
      cookie: token,
      headers: { 'If-Match': '"2"' },
    });
    expect(archivedProd.status).toBe(200);
    expect(archivedProd.headers.get('etag')).toBe('"3"');
    expect(archivedProd.data.archivedAt).toEqual(expect.any(String));

    // Double archive -> 409 CONFLICT
    expect(
      (
        await adminCall(api, 'POST', 'products/flat-white/archive', {
          cookie: token,
          headers: { 'If-Match': '"3"' },
        })
      ).status,
    ).toBe(409);

    const restoredProd = await adminCall(api, 'POST', 'products/flat-white/restore', {
      cookie: token,
      headers: { 'If-Match': '"3"' },
    });
    expect(restoredProd.status).toBe(200);
    expect(restoredProd.headers.get('etag')).toBe('"4"');
    expect(restoredProd.data.archivedAt).toBeNull();

    // Double restore -> 409 CONFLICT
    expect(
      (
        await adminCall(api, 'POST', 'products/flat-white/restore', {
          cookie: token,
          headers: { 'If-Match': '"4"' },
        })
      ).status,
    ).toBe(409);

    const prodAudit = await auditRows(su, fx.tenant, 'products', 'flat-white');
    expect(prodAudit).toHaveLength(4);
    expect(prodAudit[0]).toMatchObject({
      actor_id: boss.id,
      action: 'INSERT',
      correlation_id: reqId,
      before: null,
      after: expect.objectContaining({ id: 'flat-white', tax_rate_bp: 1000, station: 'BAR' }),
    });
    expect(prodAudit[1]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: expect.objectContaining({ tax_rate_bp: 1000, station: 'BAR', version: 1 }),
      after: expect.objectContaining({
        description: null,
        tax_rate_bp: 2000,
        station: 'HOT_BAR',
        version: 2,
      }),
    });

    // 2. Option group create -> patch -> archive -> restore
    const createdGroup = await adminCall(api, 'POST', 'option-groups', {
      cookie: token,
      body: { id: 'sut-secimi', name: { tr: 'Süt seçimi', en: 'Milk' }, min: 0, max: 1 },
    });
    expect(createdGroup.status).toBe(201);
    expect(createdGroup.headers.get('etag')).toBe('"1"');
    expect(createdGroup.data).toMatchObject({ id: 'sut-secimi', min: 0, max: 1, version: 1 });

    const patchedGroup = await adminCall(api, 'PATCH', 'option-groups/sut-secimi', {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { min: 1, max: 2 },
    });
    expect(patchedGroup.status).toBe(200);
    expect(patchedGroup.data).toMatchObject({ min: 1, max: 2, version: 2 });

    expect(
      (
        await adminCall(api, 'POST', 'option-groups/sut-secimi/archive', {
          cookie: token,
          headers: { 'If-Match': '"2"' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await adminCall(api, 'POST', 'option-groups/sut-secimi/restore', {
          cookie: token,
          headers: { 'If-Match': '"3"' },
        })
      ).status,
    ).toBe(200);
    expect(await auditRows(su, fx.tenant, 'option_groups', 'sut-secimi')).toHaveLength(4);

    // 3. Option choices CRUD (including set-menu productId) + archive/restore + atomic reorder
    const ch1 = await adminCall(api, 'POST', 'option-groups/sut-secimi/choices', {
      cookie: token,
      body: { id: 'tam-yagli', name: { tr: 'Tam yağlı' }, priceDeltaMinor: 0 },
    });
    expect(ch1.status).toBe(201);
    expect(ch1.data).toMatchObject({
      groupId: 'sut-secimi',
      id: 'tam-yagli',
      position: 0,
      priceDeltaMinor: 0,
      productId: null,
      available: true,
    });

    const ch2 = await adminCall(api, 'POST', 'option-groups/sut-secimi/choices', {
      cookie: token,
      body: {
        id: 'yulaf',
        name: { tr: 'Yulaf sütü', en: 'Oat milk' },
        priceDeltaMinor: 5000,
        productId: 'iced-latte',
      },
    });
    expect(ch2.status).toBe(201);
    expect(ch2.data).toMatchObject({
      id: 'yulaf',
      position: 1,
      priceDeltaMinor: 5000,
      productId: 'iced-latte',
    });

    const patchedChoice = await adminCall(api, 'PATCH', 'option-groups/sut-secimi/choices/yulaf', {
      cookie: token,
      headers: { 'If-Match': '"1"' },
      body: { priceDeltaMinor: 6000, available: false },
    });
    expect(patchedChoice.status).toBe(200);
    expect(patchedChoice.data).toMatchObject({
      priceDeltaMinor: 6000,
      available: false,
      version: 2,
    });

    const choiceAudit = await auditRows(su, fx.tenant, 'option_choices', 'sut-secimi:yulaf');
    expect(choiceAudit).toHaveLength(2);
    expect(choiceAudit[1]).toMatchObject({
      actor_id: boss.id,
      action: 'UPDATE',
      before: { price_delta_minor: 5000, available: true, version: 1 },
      after: { price_delta_minor: 6000, available: false, version: 2 },
    });

    // Reorder choices atomically; non-permutation -> 409 ORDER_MISMATCH
    expect(
      await adminCall(api, 'PUT', 'option-groups/sut-secimi/choices/order', {
        cookie: token,
        body: { choiceIds: ['yulaf'] },
      }),
    ).toMatchObject({ status: 409, data: { message: 'ORDER_MISMATCH' } });
    // A repeated id is the request's own fault: 400 naming the field, before any lock.
    expect(
      await adminCall(api, 'PUT', 'option-groups/sut-secimi/choices/order', {
        cookie: token,
        body: { choiceIds: ['yulaf', 'yulaf'] },
      }),
    ).toMatchObject({
      status: 400,
      data: {
        message: 'INVALID_REQUEST',
        details: { fields: [{ field: 'choiceIds', reason: 'must contain distinct ids' }] },
      },
    });

    const reordered = await adminCall(api, 'PUT', 'option-groups/sut-secimi/choices/order', {
      cookie: token,
      body: { choiceIds: ['yulaf', 'tam-yagli'] },
    });
    expect(reordered.status).toBe(200);
    expect(reordered.data.items.map((c: { id: string }) => c.id)).toEqual(['yulaf', 'tam-yagli']);

    // 4. Attach option groups to product with If-Match on product
    const g2 = (
      await adminCall(api, 'POST', 'option-groups', {
        cookie: token,
        body: { id: 'ek-shot', name: { tr: 'Ek shot' }, min: 0, max: 1 },
      })
    ).data;

    const getLinksBefore = await adminCall(api, 'GET', 'products/flat-white/option-groups', {
      cookie: token,
    });
    expect(getLinksBefore.status).toBe(200);
    expect(getLinksBefore.headers.get('etag')).toBe('"4"');
    expect(getLinksBefore.data).toEqual({ items: [] });

    expect(
      await adminCall(api, 'PUT', 'products/flat-white/option-groups', {
        cookie: token,
        headers: { 'If-Match': '"4"' },
        body: { groupIds: ['sut-secimi', 'sut-secimi'] },
      }),
    ).toMatchObject({
      status: 400,
      data: { details: { fields: [{ field: 'groupIds', reason: 'must contain distinct ids' }] } },
    });
    const putLinks = await adminCall(api, 'PUT', 'products/flat-white/option-groups', {
      cookie: token,
      headers: { 'If-Match': '"4"' },
      body: { groupIds: [g2.id, 'sut-secimi'] },
    });
    expect(putLinks.status).toBe(200);
    expect(putLinks.headers.get('etag')).toBe('"5"');
    expect(
      putLinks.data.items.map((x: { groupId: string; position: number }) => [
        x.groupId,
        x.position,
      ]),
    ).toEqual([
      ['ek-shot', 0],
      ['sut-secimi', 1],
    ]);

    // Replace ordering & detach one group
    const putLinks2 = await adminCall(api, 'PUT', 'products/flat-white/option-groups', {
      cookie: token,
      headers: { 'If-Match': '"5"' },
      body: { groupIds: ['sut-secimi'] },
    });
    expect(putLinks2.status).toBe(200);
    expect(putLinks2.headers.get('etag')).toBe('"6"');
    expect(putLinks2.data.items).toHaveLength(1);
    expect(putLinks2.data.items[0]).toMatchObject({ groupId: 'sut-secimi', position: 0 });
    expect(
      await auditRows(su, fx.tenant, 'product_option_groups', 'flat-white:ek-shot'),
    ).toHaveLength(2);
  });

  it('enforces auth, TENANT_REQUIRED, STAFF read-only and MANAGER write across product/option routes', async () => {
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

    const group = (
      await adminCall(api, 'POST', 'option-groups', {
        cookie: bossLogin.token,
        body: { id: 'g-perm', name: { tr: 'G' }, min: 0, max: 1 },
      })
    ).data;
    const choice = (
      await adminCall(api, 'POST', `option-groups/${group.id}/choices`, {
        cookie: bossLogin.token,
        body: { id: 'c-perm', name: { tr: 'C' } },
      })
    ).data;

    const reads = [
      'products',
      'products/iced-latte',
      'products/iced-latte/option-groups',
      'option-groups',
      `option-groups/${group.id}`,
      `option-groups/${group.id}/choices`,
      `option-groups/${group.id}/choices/${choice.id}`,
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
      {
        method: 'POST',
        path: 'products',
        body: { name: { tr: 'X' }, taxRateBp: 1000, station: 'BAR' },
      },
      {
        method: 'PATCH',
        path: 'products/iced-latte',
        headers: { 'If-Match': '"1"' },
        body: { station: 'KITCHEN' },
      },
      { method: 'POST', path: 'products/iced-latte/archive', headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: 'products/iced-latte/restore', headers: { 'If-Match': '"1"' } },
      {
        method: 'PUT',
        path: 'products/iced-latte/option-groups',
        headers: { 'If-Match': '"1"' },
        body: { groupIds: [group.id] },
      },
      { method: 'POST', path: 'option-groups', body: { name: { tr: 'X' }, min: 0, max: 1 } },
      {
        method: 'PATCH',
        path: `option-groups/${group.id}`,
        headers: { 'If-Match': '"1"' },
        body: { max: 2 },
      },
      { method: 'POST', path: `option-groups/${group.id}/archive`, headers: { 'If-Match': '"1"' } },
      { method: 'POST', path: `option-groups/${group.id}/restore`, headers: { 'If-Match': '"1"' } },
      {
        method: 'POST',
        path: `option-groups/${group.id}/choices`,
        body: { name: { tr: 'X' } },
      },
      {
        method: 'PUT',
        path: `option-groups/${group.id}/choices/order`,
        body: { choiceIds: [choice.id] },
      },
      {
        method: 'PATCH',
        path: `option-groups/${group.id}/choices/${choice.id}`,
        headers: { 'If-Match': '"1"' },
        body: { available: false },
      },
      {
        method: 'POST',
        path: `option-groups/${group.id}/choices/${choice.id}/archive`,
        headers: { 'If-Match': '"1"' },
      },
      {
        method: 'POST',
        path: `option-groups/${group.id}/choices/${choice.id}/restore`,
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

    // MANAGER is allowed to write products & option groups.
    const mgrProd = await adminCall(api, 'POST', 'products', {
      cookie: managerLogin.token,
      body: { id: 'mgr-coffee', name: { tr: 'Mgr' }, taxRateBp: 1000, station: 'BAR' },
    });
    expect(mgrProd.status).toBe(201);
    expect(
      (
        await adminCall(api, 'PUT', 'products/mgr-coffee/option-groups', {
          cookie: managerLogin.token,
          headers: { 'If-Match': '"1"' },
          body: { groupIds: [group.id] },
        })
      ).status,
    ).toBe(200);
  });

  it('validates inputs, preconditions, min/max rules, concurrent PATCH/PUT, idempotency and slug pagination', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);

    // Validation & unknown/malformed ids -> never 500
    expect(await adminCall(api, 'GET', 'products/BAD_SLUG', { cookie: token })).toMatchObject({
      status: 400,
      data: { message: 'INVALID_REQUEST' },
    });
    expect(await adminCall(api, 'GET', 'products/non-existent', { cookie: token })).toMatchObject({
      status: 404,
      data: { message: 'NOT_FOUND' },
    });
    expect(
      await adminCall(api, 'POST', 'option-groups', {
        cookie: token,
        body: { name: { tr: 'Bad' }, min: 3, max: 2 },
      }),
    ).toMatchObject({ status: 400, data: { message: 'INVALID_REQUEST' } });

    // PATCH option-group violating max >= max(min, 1) against existing row -> 400 with field detail
    const grp = (
      await adminCall(api, 'POST', 'option-groups', {
        cookie: token,
        body: { id: 'rng-grp', name: { tr: 'Range' }, min: 2, max: 3 },
      })
    ).data;
    expect(
      await adminCall(api, 'PATCH', `option-groups/${grp.id}`, {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { max: 1 },
      }),
    ).toMatchObject({
      status: 400,
      data: {
        message: 'INVALID_REQUEST',
        details: { fields: [{ field: 'max', reason: 'must be at least max(min, 1)' }] },
      },
    });

    // Missing/stale If-Match on PATCH and PUT option-groups
    expect(
      await adminCall(api, 'PATCH', 'products/iced-latte', {
        cookie: token,
        body: { station: 'KITCHEN' },
      }),
    ).toMatchObject({ status: 428, data: { message: 'PRECONDITION_REQUIRED' } });
    expect(
      await adminCall(api, 'PUT', 'products/iced-latte/option-groups', {
        cookie: token,
        headers: { 'If-Match': '"99"' },
        body: { groupIds: [] },
      }),
    ).toMatchObject({ status: 412, data: { message: 'VERSION_MISMATCH' } });

    // Concurrent PATCH on product -> [200, 412]
    const [p1, p2] = await Promise.all([
      adminCall(api, 'PATCH', 'products/iced-latte', {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { station: 'BAR_A' },
      }),
      adminCall(api, 'PATCH', 'products/iced-latte', {
        cookie: token,
        headers: { 'If-Match': '"1"' },
        body: { station: 'BAR_B' },
      }),
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 412]);

    // Concurrent PUT /products/:id/option-groups -> [200, 412]
    const [l1, l2] = await Promise.all([
      adminCall(api, 'PUT', 'products/iced-latte/option-groups', {
        cookie: token,
        headers: { 'If-Match': '"2"' },
        body: { groupIds: [grp.id] },
      }),
      adminCall(api, 'PUT', 'products/iced-latte/option-groups', {
        cookie: token,
        headers: { 'If-Match': '"2"' },
        body: { groupIds: [] },
      }),
    ]);
    expect([l1.status, l2.status].sort()).toEqual([200, 412]);

    // Concurrent choice reorders -> no deadlock, final order is always a valid permutation
    for (const cid of ['c1', 'c2', 'c3']) {
      expect(
        (
          await adminCall(api, 'POST', `option-groups/${grp.id}/choices`, {
            cookie: token,
            body: { id: cid, name: { tr: cid } },
          })
        ).status,
      ).toBe(201);
    }
    const [r1, r2] = await Promise.all([
      adminCall(api, 'PUT', `option-groups/${grp.id}/choices/order`, {
        cookie: token,
        body: { choiceIds: ['c3', 'c1', 'c2'] },
      }),
      adminCall(api, 'PUT', `option-groups/${grp.id}/choices/order`, {
        cookie: token,
        body: { choiceIds: ['c2', 'c3', 'c1'] },
      }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const finalChoices = (
      await adminCall(api, 'GET', `option-groups/${grp.id}/choices`, { cookie: token })
    ).data.items.map((c: { id: string }) => c.id);
    expect([
      ['c3', 'c1', 'c2'],
      ['c2', 'c3', 'c1'],
    ]).toContainEqual(finalChoices);

    // Idempotent creates (auto-id & canonical localized text order)
    const key = randomUUID();
    const first = await adminCall(api, 'POST', 'products', {
      cookie: token,
      headers: { 'Idempotency-Key': key.toUpperCase() },
      body: { name: { tr: 'Çay', en: 'Tea' }, taxRateBp: 1000, station: 'BAR' },
    });
    const replay = await adminCall(api, 'POST', 'products', {
      cookie: token,
      headers: { 'Idempotency-Key': key.toLowerCase() },
      body: { name: { en: 'Tea', tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' },
    });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual(first.data);
    expect(
      await adminCall(api, 'POST', 'products', {
        cookie: token,
        headers: { 'Idempotency-Key': key },
        body: { name: { tr: 'Kahve' }, taxRateBp: 1000, station: 'BAR' },
      }),
    ).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });

    // Slug cursor pagination with archived filter and mid-insert
    const createdSlugs: string[] = [];
    for (let i = 0; i < 4; i++) {
      const p = await adminCall(api, 'POST', 'products', {
        cookie: token,
        body: { id: `page-item-${i}`, name: { tr: `P${i}` }, taxRateBp: 1000, station: 'BAR' },
      });
      expect(p.status).toBe(201);
      createdSlugs.push(p.data.id);
    }
    await adminCall(api, 'POST', `products/${createdSlugs[1]}/archive`, {
      cookie: token,
      headers: { 'If-Match': '"1"' },
    });

    const pPage1 = await adminCall(api, 'GET', 'products?limit=2', { cookie: token });
    expect(pPage1.status).toBe(200);
    expect(pPage1.data.items).toHaveLength(2);
    expect(pPage1.data.nextCursor).toEqual(expect.any(String));

    const mid = await adminCall(api, 'POST', 'products', {
      cookie: token,
      body: { id: 'page-item-mid', name: { tr: 'Mid' }, taxRateBp: 1000, station: 'BAR' },
    });
    expect(mid.status).toBe(201);

    const seen: string[] = pPage1.data.items.map((x: { id: string }) => x.id);
    let cursor: string | null = pPage1.data.nextCursor;
    while (cursor) {
      const next = await adminCall(
        api,
        'GET',
        `products?limit=2&cursor=${encodeURIComponent(cursor)}`,
        { cookie: token },
      );
      expect(next.status).toBe(200);
      seen.push(...next.data.items.map((x: { id: string }) => x.id));
      cursor = next.data.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).not.toContain(createdSlugs[1]);
    expect(seen).toContain('page-item-mid');

    const onlyArchived = await adminCall(api, 'GET', 'products?archived=only', { cookie: token });
    expect(onlyArchived.data.items.map((x: { id: string }) => x.id)).toEqual([createdSlugs[1]]);
  });
});
