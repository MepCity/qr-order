import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  HOOK_BODY_LIMIT,
  SEAL_OVERHEAD,
  SIMULATOR_HOOK_PROFILE,
  encodeEnvelope,
  envelopeDigest,
  generateSealingKeyPair,
  sealedKeyVersion,
} from '@qr/payments';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isAdminPath } from '../../src/admin/admin-http.js';
import { ConfigError, loadConfig } from '../../src/config.js';
import { toErrorResponse } from '../../src/error-response.js';
import {
  HOOK_ROUTE,
  MemoryMissLimiter,
  memoryHookLimiters,
  paymentHooks,
} from '../../src/hooks/hooks-http.js';
import type { HooksDatabase } from '../../src/hooks/hooks-database.js';
import { ADMIN_PREFIX, SERVED_ROUTES, matchRoute } from '../../src/http.js';
import type { LogEntry } from '../../src/logging.js';

const base = {
  QR_MODE: 'local',
  QR_DEMO_DATABASE: 'postgresql://qr_runtime:secretvalue@127.0.0.1:5432/qr_demo',
  QR_STAFF_DATABASE: 'postgresql://qr_staff:staffsecret@127.0.0.1:5432/qr_demo',
  QR_PANEL_ORIGIN: 'https://panel.example',
};
const pair = generateSealingKeyPair(3);
const hooksEnv = {
  QR_HOOKS_DATABASE: 'postgresql://qr_hooks:hookssecret@127.0.0.1:5432/qr_demo',
  QR_PAYMENTS_PUBLIC_KEY: pair.publicKey,
  QR_PAYMENTS_RETURN_BASE: 'https://menu.example',
};

describe('hooks configuration', () => {
  it('is off without its variables and on with both', () => {
    expect(loadConfig(base).hooks).toBeNull();
    const hooks = loadConfig({ ...base, ...hooksEnv }).hooks;
    expect(hooks?.publicKey.version).toBe(3);
    expect(hooks?.database).toMatchObject({ url: hooksEnv.QR_HOOKS_DATABASE, poolMax: 4 });
  });

  it.each([
    [{ QR_HOOKS_DATABASE: hooksEnv.QR_HOOKS_DATABASE }, 'QR_PAYMENTS_PUBLIC_KEY'],
    [{ QR_PAYMENTS_PUBLIC_KEY: pair.publicKey }, 'QR_HOOKS_DATABASE'],
    [{ ...hooksEnv, QR_HOOKS_DATABASE: base.QR_STAFF_DATABASE }, 'QR_HOOKS_DATABASE'],
    [{ ...hooksEnv, QR_PAYMENTS_PUBLIC_KEY: 'v1:short' }, 'QR_PAYMENTS_PUBLIC_KEY'],
    [{ ...hooksEnv, QR_PAYMENTS_PUBLIC_KEY: pair.privateKey }, 'QR_PAYMENTS_PUBLIC_KEY'],
    // Payments configured: the return base must be given too (the service needs the same one).
    [{ ...hooksEnv, QR_PAYMENTS_RETURN_BASE: undefined }, 'QR_PAYMENTS_RETURN_BASE'],
  ])('refuses %o', (env, name) => {
    expect(() => loadConfig({ ...base, ...env })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ...env })).toThrow(new RegExp(name));
  });

  it('refuses a private key outright, and never echoes it', () => {
    for (const env of [
      { ...base, ...hooksEnv, QR_PAYMENTS_PRIVATE_KEYS: pair.privateKey },
      { ...base, QR_PAYMENTS_PRIVATE_KEYS: pair.privateKey },
      { ...base, QR_PAYMENTS_PRIVATE_KEYS: '' },
      // Any variable with the prefix, whatever its name continues with (finding 12).
      { ...base, QR_PAYMENTS_PRIVATE_KEYS_OLD: pair.privateKey },
      { ...base, QR_PAYMENTS_PRIVATE_KEY: pair.privateKey },
      { ...base, qr_payments_private_keys: pair.privateKey },
    ]) {
      let message = '';
      try {
        loadConfig(env);
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = String(error);
      }
      expect(message.toUpperCase()).toContain('QR_PAYMENTS_PRIVATE_KEY');
      expect(message).not.toContain(pair.privateKey.slice(3, 30));
    }
  });
});

describe('hook route inventory', () => {
  it('is the only route under /v1/hooks/, neither guest nor admin', () => {
    const hooks = SERVED_ROUTES.filter((r) => r.route.startsWith('/v1/hooks/'));
    expect(hooks).toEqual([{ verb: 'POST', route: HOOK_ROUTE }]);
    const matched = matchRoute('POST', '/v1/hooks/payments/' + randomUUID());
    expect(matched).toEqual({ route: HOOK_ROUTE });
    expect(HOOK_ROUTE.startsWith(ADMIN_PREFIX)).toBe(false);
    expect(isAdminPath('/v1/hooks/payments/' + randomUUID())).toBe(false);
    for (const path of ['/v1/hooks/payments/', '/v1/hooks/payments/a/b', '/V1/hooks/payments/x'])
      expect(matchRoute('POST', path).route).toBe('UNMATCHED');
    expect(matchRoute('GET', '/v1/hooks/payments/' + randomUUID()).route).toBe('UNMATCHED');
  });
});

describe('paymentHooks', () => {
  const account = randomUUID();
  const second = randomUUID();
  const full = randomUUID();
  const iyzico = randomUUID();
  const paytr = randomUUID();
  const stored: { account: string; digest: Buffer; sealed: Buffer; version: number }[] = [];
  const logs: LogEntry[] = [];
  const fake = {
    provider: (id: string) =>
      Promise.resolve(
        id === account || id === second || id === full
          ? 'SIMULATOR'
          : id === iyzico
            ? 'IYZICO'
            : id === paytr
              ? 'PAYTR'
              : null,
      ),
    record: (id: string, digest: Buffer, sealed: Buffer, version: number) => {
      if (id === full) return Promise.resolve('FULL');
      const again = stored.some((s) => s.digest.equals(digest));
      stored.push({ account: id, digest, sealed, version });
      return Promise.resolve(again ? 'DUPLICATE' : 'STORED');
    },
  } as unknown as HooksDatabase;
  const config = loadConfig({ ...base, ...hooksEnv, QR_RATE_LIMIT_FACTOR: '0.1' }).hooks;
  let server: Server;
  let origin = '';

  if (!config) throw new Error('no hooks config');
  // Each test starts with a fresh miss budget (all requests come from 127.0.0.1).
  const hooks = { config, database: fake, limiters: memoryHookLimiters(config) };
  beforeEach(() => {
    hooks.limiters = memoryHookLimiters(config);
  });

  beforeAll(async () => {
    const handler = paymentHooks(hooks, { secret: null, addresses: [] }, (entry) =>
      logs.push(entry),
    );
    server = createServer((req, res) =>
      handler(req, res, (error) => {
        const { status, body } = toErrorResponse(error ?? new Error('fell through'));
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const post = (
    id: string,
    body: string | Uint8Array<ArrayBuffer>,
    headers: Record<string, string> = {},
  ) => fetch(`${origin}/v1/hooks/payments/${id}`, { method: 'POST', body, headers });

  it('stores the sealed body and signature header once and answers as the provider expects', async () => {
    const body = '{"merchantId":"sim_x","state":"CAPTURED","buyer":"MARKER-BUYER-7781"}';
    const headers = {
      'x-sim-signature': 'MARKER-SIGNATURE-1',
      cookie: 'a=b',
      'content-type': 'x/y',
    };
    const response = await post(account, body, headers);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(SIMULATOR_HOOK_PROFILE.reply.contentType);
    expect(await response.text()).toBe('OK');
    const envelope = encodeEnvelope(SIMULATOR_HOOK_PROFILE, headers, Buffer.from(body));
    const [first] = stored;
    expect(first?.account).toBe(account);
    expect(first?.digest.equals(envelopeDigest(envelope))).toBe(true);
    expect(first?.version).toBe(3);
    expect(first && sealedKeyVersion(first.sealed)).toBe(3);
    expect(first?.sealed.length).toBe(envelope.length + SEAL_OVERHEAD);
    expect(first?.sealed.includes(Buffer.from('MARKER'))).toBe(false);
    // The same delivery again is acknowledged the same; the database keeps one.
    expect((await post(account, body, headers)).status).toBe(200);
    expect(logs.map((l) => [l.event, l.stored])).toEqual([
      ['payment_hook', true],
      ['payment_hook', false],
    ]);
    expect(JSON.stringify(logs)).not.toContain('MARKER');
  });

  it("answers 404 for an unknown or malformed account or one without a profile, 413 beyond the profile's limit", async () => {
    expect((await post(randomUUID(), '{}')).status).toBe(404);
    expect((await post('not-an-id', '{}')).status).toBe(404);
    // A provider without an adapter has no notification profile (decision 59).
    expect((await post(paytr, '{}')).status).toBe(404);
    // iyzico's sandbox adapter has one: its signature header is stored, its body up to 8 KiB.
    expect((await post(iyzico, '{}', { 'x-iyz-signature-v3': 'a'.repeat(64) })).status).toBe(200);
    expect(stored.at(-1)?.account).toBe(iyzico);
    const iyzicoBig = new Uint8Array(8 * 1024 + 1).fill(0x61);
    expect((await post(iyzico, iyzicoBig)).status).toBe(413);
    // The simulator's profile takes at most 2 KiB (its notifications are far smaller); the
    // endpoint's ceiling for any profile stays 64 KiB.
    expect(SIMULATOR_HOOK_PROFILE.bodyLimit).toBe(2048);
    expect(HOOK_BODY_LIMIT).toBe(64 * 1024);
    const big = new Uint8Array(SIMULATOR_HOOK_PROFILE.bodyLimit + 1).fill(0x61);
    expect((await post(second, big)).status).toBe(413);
    const exact = new Uint8Array(SIMULATOR_HOOK_PROFILE.bodyLimit).fill(0x62);
    expect((await post(second, exact)).status).toBe(200);
    const header = await post(second, '{}', { 'x-sim-signature': 'x'.repeat(300) });
    expect(header.status).toBe(400);
  });

  it('answers 429 when the account has too many unprocessed notifications', async () => {
    const response = await post(full, '{"n":1}');
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ message: 'RATE_LIMITED' });
    expect(logs.some((l) => l.event === 'payment_hook_full' && l.accountId === full)).toBe(true);
  });

  it("never throttles a known account's notifications; misses are limited per client", async () => {
    // Genuine traffic from one (shared) address: far beyond the miss budget, all stored.
    for (let i = 0; i < 40; i++) expect((await post(account, `{"n":${i}}`)).status).toBe(200);
    // Misses from the same address run the budget dry (factor 0.1: 3), then the client waits.
    let status = 404;
    for (let i = 0; i < 10 && status !== 429; i++) status = (await post(randomUUID(), '{}')).status;
    expect(status).toBe(429);
    expect((await post(account, '{"after":1}')).status).toBe(429);
  });
});

describe('MemoryMissLimiter', () => {
  it('charges misses only and refuses the client until its bucket refills', () => {
    let now = 0;
    const limiter = new MemoryMissLimiter({ capacity: 2, perMinute: 60 }, 10, () => now);
    expect(limiter.check('c').allowed).toBe(true);
    limiter.charge('c');
    limiter.charge('c');
    expect(limiter.check('c').allowed).toBe(true);
    limiter.charge('c');
    expect(limiter.check('c')).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(limiter.check('other').allowed).toBe(true);
    now += 1_000;
    expect(limiter.check('c').allowed).toBe(true);
  });
});
