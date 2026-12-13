import { randomBytes, randomUUID } from 'node:crypto';
import { ORDER_BODY_LIMIT_BYTES, largestOrderBody } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { client, config, runtimeUrl, sha, tokenOf, useApi } from './support.js';

const api = useApi();
const { request, guest, cartFor } = client(api);
const cafe = tokenOf('salon-12');

describe('HTTP boundary', () => {
  const post = (headers: Record<string, string>, body: string) =>
    fetch(api.origin + '/v1/q/' + cafe + '/orders', { method: 'POST', headers, body }).then(
      async (r) => ({
        status: r.status,
        data: await r.json(),
      }),
    );

  it('requires a valid Idempotency-Key and Authorization header', async () => {
    const token = await guest(cafe);
    const json = { 'Content-Type': 'application/json' };
    const body = JSON.stringify(await cartFor(cafe));
    const auth = { Authorization: 'Bearer ' + token };
    const invalid = { statusCode: 400, message: 'INVALID_REQUEST' };
    expect(await post({ ...json, ...auth }, body)).toEqual({ status: 400, data: invalid });
    expect(await post({ ...json, ...auth, 'Idempotency-Key': 'abc' }, body)).toEqual({
      status: 400,
      data: invalid,
    });
    const key = { 'Idempotency-Key': randomUUID() };
    for (const [headers, message] of [
      [{}, 'SESSION_REQUIRED'],
      [{ Authorization: token }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Bearer ' + token.toUpperCase() }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Basic ' + token }, 'SESSION_REQUIRED'],
      [{ Authorization: 'Bearer ' + 'a'.repeat(64) }, 'SESSION_INVALID'],
    ] as const) {
      expect(await post({ ...json, ...key, ...headers }, body)).toEqual({
        status: 401,
        data: { statusCode: 401, message },
      });
    }
    const order = await request(cafe, 'orders/' + randomUUID());
    expect(order.data).toEqual({ statusCode: 401, message: 'SESSION_REQUIRED' });
    expect((await request(cafe, 'orders/not-a-uuid', 'GET', token)).status).toBe(400);
  });

  it('answers malformed, oversized and non-JSON bodies with the uniform error body', async () => {
    const cart = await cartFor(cafe);
    const headers = {
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
      Authorization: 'Bearer ' + (await guest(cafe)),
    };
    expect(await post(headers, '{"payment":')).toEqual({
      status: 400,
      data: { statusCode: 400, message: 'INVALID_JSON' },
    });
    const huge = JSON.stringify({ ...cart, note: 'a'.repeat(ORDER_BODY_LIMIT_BYTES) });
    expect(await post(headers, huge)).toEqual({
      status: 413,
      data: { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' },
    });
    expect(await post({ ...headers, 'Content-Type': 'text/plain' }, JSON.stringify(cart))).toEqual({
      status: 400,
      data: { statusCode: 400, message: 'INVALID_REQUEST' },
    });
  });

  it('reads every body up to the limit derived from the schema, none beyond it', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
      Authorization: 'Bearer ' + (await guest(cafe)),
    };
    const largest = JSON.stringify(largestOrderBody());
    const size = Buffer.byteLength(largest);
    // The audit's 94,604-byte basket was refused with 413 under the former 64 KiB limit.
    expect(size).toBeGreaterThan(64 * 1024);
    // Read, parsed and valid: the order itself decides (its settings version is made up).
    const stale = { status: 409, data: { statusCode: 409, message: 'POLICY_CHANGED' } };
    expect(await post(headers, largest)).toEqual(stale);
    const full = largest + ' '.repeat(ORDER_BODY_LIMIT_BYTES - size);
    expect(Buffer.byteLength(full)).toBe(ORDER_BODY_LIMIT_BYTES);
    expect(await post(headers, full)).toEqual(stale);
    expect(await post(headers, full + ' ')).toEqual({
      status: 413,
      data: { statusCode: 413, message: 'PAYLOAD_TOO_LARGE' },
    });
  });

  it('answers unknown routes with the uniform body and hides the framework', async () => {
    const r = await fetch(api.origin + '/v1/nothing-here');
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ statusCode: 404, message: 'NOT_FOUND' });
    expect(r.headers.get('x-powered-by')).toBe(null);
    expect((await fetch(api.origin + '/v1/q/' + cafe + '/menu')).headers.get('x-powered-by')).toBe(
      null,
    );
    // The old code-based paths are gone.
    expect((await fetch(api.origin + '/v1/points/salon-12/menu')).status).toBe(404);
  });

  it('echoes a safe request id, replaces an unsafe one and logs each request without the token', async () => {
    const own = 'trace-' + randomBytes(4).toString('hex');
    const echoed = await fetch(api.origin + '/v1/q/' + cafe + '/menu?locale=en', {
      headers: { 'X-Request-Id': own },
    });
    expect(echoed.headers.get('x-request-id')).toBe(own);
    const replaced = await fetch(api.origin + '/v1/q/' + cafe + '/menu', {
      headers: { 'X-Request-Id': 'bad id; drop' },
    });
    const generated = replaced.headers.get('x-request-id');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    const failed = await fetch(api.origin + '/v1/q/' + 'B'.repeat(22) + '/menu');
    expect(failed.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const line = api.logs.find((l) => l.requestId === own);
    expect(line).toMatchObject({
      level: 'info',
      event: 'http_request',
      method: 'GET',
      route: '/v1/q/:token/menu',
      point: sha(cafe).slice(0, 12),
      status: 200,
      aborted: false,
    });
    expect(typeof line?.durationMs).toBe('number');
    expect(JSON.stringify(api.logs)).not.toContain(cafe);
    expect(api.logs.find((l) => l.requestId === generated)).toMatchObject({ status: 200 });
    expect(api.logs.find((l) => l.requestId === failed.headers.get('x-request-id'))).toMatchObject({
      status: 404,
    });
  });

  it('routes exactly: other spellings of a guest path are 404 and never log the token', async () => {
    const variants = [
      '/V1/Q/' + cafe + '/menu',
      '/v1/Q/' + cafe + '/menu',
      '/v1/q/' + cafe + '/MENU',
      '//v1/q/' + cafe + '/menu',
      '/v1//q/' + cafe + '/menu',
      '/v1/q/' + cafe + '/menu/',
      '/v1/q/' + cafe + '//menu',
      '/v1/q/' + cafe + '%2Fmenu',
      '/v1/q/' + cafe + '/menu;x',
    ];
    const ids: string[] = [];
    for (const variant of variants) {
      const id = 'variant-' + randomBytes(4).toString('hex');
      ids.push(id);
      const r = await fetch(api.origin + variant, { headers: { 'X-Request-Id': id } });
      expect({ variant, status: r.status }).toEqual({ variant, status: 404 });
      const body = await r.text();
      expect(body).not.toContain(cafe);
      expect(JSON.parse(body)).toEqual({ statusCode: 404, message: expect.any(String) });
    }
    const sessions = await fetch(api.origin + '/V1/Q/' + cafe + '/sessions', { method: 'POST' });
    expect(sessions.status).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const id of ids)
      expect(api.logs.find((l) => l.requestId === id)).toMatchObject({ route: 'UNMATCHED' });
    expect(JSON.stringify(api.logs)).not.toContain(cafe);
    expect(JSON.stringify(api.logs).toLowerCase()).not.toContain(cafe.toLowerCase());
  });

  it('answers a percent-encoded token like an unknown point, on every guest route', async () => {
    const hex = (c: string) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
    const encoded = [hex(cafe[0] ?? ''), cafe.slice(1)].join('');
    const whole = [...cafe].map(hex).join('');
    for (const token of [encoded, whole]) {
      const menu = await fetch(api.origin + '/v1/q/' + token + '/menu');
      expect(menu.status).toBe(404);
      expect(await menu.json()).toEqual({ statusCode: 404, message: 'UNKNOWN_POINT' });
      const session = await fetch(api.origin + '/v1/q/' + token + '/sessions', { method: 'POST' });
      expect(session.status).toBe(404);
    }
    // The decoded token itself still works.
    expect((await fetch(api.origin + '/v1/q/' + cafe + '/menu')).status).toBe(200);
  });

  it('reports liveness and readiness outside /v1', async () => {
    for (const path of ['/healthz', '/readyz']) {
      const r = await fetch(api.origin + path);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ status: 'ok' });
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect((await fetch(api.origin + '/v1/healthz')).status).toBe(404);
  });

  it('reports not ready when the database is unreachable but stays alive', async () => {
    const unreachable = new URL(runtimeUrl);
    unreachable.port = '1';
    const down = await createApp(
      { ...config, database: { ...config.database, url: unreachable.href } },
      { log: () => undefined },
    );
    down.useLogger(false);
    await down.listen(0, '127.0.0.1');
    try {
      const url = await down.getUrl();
      expect((await fetch(url + '/healthz')).status).toBe(200);
      const ready = await fetch(url + '/readyz');
      expect(ready.status).toBe(503);
      expect(await ready.json()).toEqual({ statusCode: 503, message: 'NOT_READY' });
    } finally {
      await down.close();
    }
  });
});
