import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminCall, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

async function owner() {
  const fx = await fixture(api);
  const boss = await createOwner(api, fx.tenant);
  const { token } = await loginStaff(api, boss);
  return { fx, cookie: token };
}

const product = (id: string, name = 'Çay') => ({
  id,
  name: { tr: name },
  taxRateBp: 1000,
  station: 'BAR',
});

describe('admin Idempotency-Key (admin_requests)', () => {
  it('never answers 201 with an existing row for a new key: a taken slug is 409 CONFLICT', async () => {
    const { cookie } = await owner();
    const slug = 'cay-' + randomUUID().slice(0, 6);
    const plain = await adminCall(api, 'POST', 'products', { cookie, body: product(slug) });
    expect(plain.status).toBe(201);
    // The same body under a fresh key once came back 201 with the row above.
    const keyed = await adminCall(api, 'POST', 'products', {
      cookie,
      headers: { 'Idempotency-Key': randomUUID() },
      body: product(slug),
    });
    expect([keyed.status, keyed.data.message]).toEqual([409, 'CONFLICT']);
    // Sections and choices with caller-chosen ids alike.
    const menu = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'M' } });
    const section = { id: 'sicak', name: { tr: 'Sıcak' } };
    const path = `menus/${menu.data.id}/sections`;
    expect((await adminCall(api, 'POST', path, { cookie, body: section })).status).toBe(201);
    const again = await adminCall(api, 'POST', path, {
      cookie,
      headers: { 'Idempotency-Key': randomUUID() },
      body: section,
    });
    expect([again.status, again.data.message]).toEqual([409, 'CONFLICT']);
  });

  it('replays the recorded row for the same request, even after it changed, and refuses any other', async () => {
    const { fx, cookie } = await owner();
    const key = randomUUID();
    const body = { name: 'Idem', theme: 'luwi' };
    const first = await adminCall(api, 'POST', 'brands', {
      cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect(first.status).toBe(201);
    const recorded = await su.query(
      'SELECT resource, resource_id, octet_length(digest) AS bytes FROM admin_requests WHERE tenant_id = $1 AND key = $2',
      [fx.tenant, key],
    );
    expect(recorded.rows).toEqual([{ resource: 'brands', resource_id: first.data.id, bytes: 32 }]);
    const renamed = await adminCall(api, 'PATCH', `brands/${first.data.id}`, {
      cookie,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Yeni ad' },
    });
    expect(renamed.status).toBe(200);
    // The replay names the row the key made, as it is now; no second row.
    const replay = await adminCall(api, 'POST', 'brands', {
      cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect([replay.status, replay.data.id, replay.data.version]).toEqual([201, first.data.id, 2]);
    const count = await su.query(
      'SELECT count(*)::int AS n FROM brands WHERE tenant_id = $1 AND name = $2',
      [fx.tenant, 'Idem'],
    );
    expect(count.rows).toEqual([{ n: 0 }]);
    // Another body, or another resource, under the same key.
    for (const [path, other] of [
      ['brands', { name: 'Başka', theme: 'luwi' }],
      ['menus', { name: 'Idem' }],
    ] as const) {
      const reused = await adminCall(api, 'POST', path, {
        cookie,
        headers: { 'Idempotency-Key': key },
        body: other,
      });
      expect([path, reused.status, reused.data.message]).toEqual([path, 409, 'REQUEST_KEY_REUSED']);
    }
    // Another tenant's key space is its own.
    const b = await owner();
    const elsewhere = await adminCall(api, 'POST', 'brands', {
      cookie: b.cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect(elsewhere.status).toBe(201);
    expect(elsewhere.data.id).not.toBe(first.data.id);
  });

  it('keys child creates by their route parameters too', async () => {
    const { cookie } = await owner();
    const key = randomUUID();
    const one = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'Bir' } });
    const two = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'Iki' } });
    const section = { name: { tr: 'Bölüm' } };
    const first = await adminCall(api, 'POST', `menus/${one.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect(first.status).toBe(201);
    const replay = await adminCall(api, 'POST', `menus/${one.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect([replay.status, replay.data]).toEqual([201, first.data]);
    const otherMenu = await adminCall(api, 'POST', `menus/${two.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect([otherMenu.status, otherMenu.data.message]).toEqual([409, 'REQUEST_KEY_REUSED']);
  });
});
