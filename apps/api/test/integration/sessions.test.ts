import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { client, finishWork, fixture, owned, sha, tenantOf, tokenOf, useApi } from './support.js';

const api = useApi();
const { request, guest, submit, cartFor } = client(api);
const [cafe, garden, other] = ['salon-12', 'bahce-7', 'diger-1'].map(tokenOf) as [
  string,
  string,
  string,
];

describe('sessions', () => {
  it('revokes old sessions on turnover even though the printed token is unchanged', async () => {
    const v = await fixture(api);
    const a = await guest(v.token);
    const cart = await cartFor(v.token);
    const r = await submit(v.token, a, cart);
    expect(r.status).toBe(201);
    await finishWork(api, v.tenant, v.pointId);
    await owned(api, v.tenant, 'UPDATE visits SET closed_at = now() WHERE point_id = $1', [
      v.pointId,
    ]);
    const closed = await request(v.token, 'sessions', 'POST');
    expect(closed.status).toBe(409);
    expect(closed.data).toEqual({ statusCode: 409, message: 'POINT_CLOSED' });
    const menu = await request(v.token, 'menu');
    expect(menu.status).toBe(200);
    expect(menu.data.ordering).toEqual({ open: false, reason: 'POINT_CLOSED' });
    await owned(api, v.tenant, 'INSERT INTO visits (tenant_id, id, point_id) VALUES ($1, $2, $3)', [
      v.tenant,
      randomUUID(),
      v.pointId,
    ]);
    expect((await submit(v.token, a, cart)).status).toBe(401);
    expect(
      (await request(v.token, 'orders/' + r.data.id, 'GET', await guest(v.token))).status,
    ).toBe(404);
  });

  it('expires a guest credential without touching other guests', async () => {
    const [a, b] = await Promise.all([guest(cafe), guest(cafe)]);
    const cart = await cartFor(cafe);
    await owned(
      api,
      tenantOf('salon-12'),
      `UPDATE guests SET created_at = created_at - interval '5 hours',
         expires_at = now() - interval '1 minute' WHERE token_hash = $1`,
      [sha(a)],
    );
    const expired = await submit(cafe, a, cart);
    expect(expired.status).toBe(401);
    expect(expired.data).toEqual({ statusCode: 401, message: 'SESSION_INVALID' });
    expect((await submit(cafe, b, cart)).status).toBe(201);
  });

  it('does not reveal an order through another point token', async () => {
    const a = await guest(cafe);
    const r = await submit(cafe, a, await cartFor(cafe));
    expect(r.status).toBe(201);
    const elsewhere = await request(garden, 'orders/' + r.data.id, 'GET', a);
    expect(elsewhere.status).toBe(401);
    expect(elsewhere.data).toEqual({ statusCode: 401, message: 'SESSION_INVALID' });
    const local = await request(garden, 'orders/' + r.data.id, 'GET', await guest(garden));
    expect(local.data).toEqual({ statusCode: 404, message: 'ORDER_NOT_FOUND' });
    const tenant = await request(other, 'orders/' + r.data.id, 'GET', await guest(other));
    expect(tenant.data).toEqual({ statusCode: 404, message: 'ORDER_NOT_FOUND' });
  });
});
