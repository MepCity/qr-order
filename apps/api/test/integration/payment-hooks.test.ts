import { randomUUID } from 'node:crypto';
import { generateSealingKeyPair } from '@qr/payments';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { config, useApi } from './support.js';

/**
 * The payment notification endpoint inside the real application: outside the guest and admin
 * boundaries (no Origin, no cookie, no session), before the JSON parser, on its own qr_hooks
 * pool. The full path (sealed storage, verification by the payments service) is tested end to
 * end in apps/worker/test/integration/payments-*.test.ts.
 */
const hooksUrl = process.env.QR_TEST_HOOKS_DATABASE ?? '';
if (!hooksUrl || new URL(hooksUrl).username !== 'qr_hooks') throw Error('Use pnpm verify');

const withHooks = loadConfig({
  ...process.env,
  QR_RATE_LIMIT_FACTOR: '1000',
  QR_HOOKS_DATABASE: hooksUrl,
  QR_PAYMENTS_PUBLIC_KEY: generateSealingKeyPair(1).publicKey,
  QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:9',
});

const post = (
  origin: string,
  account: string,
  body: string,
  headers: Record<string, string> = {},
) => fetch(`${origin}/v1/hooks/payments/${account}`, { method: 'POST', body, headers });

describe('payment hooks, configured', () => {
  const api = useApi({ config: withHooks });

  it('needs no Origin, cookie or session, and never reaches the JSON parser', async () => {
    const response = await post(api.origin, randomUUID(), '{not json', {
      'content-type': 'application/json',
      origin: 'https://evil.example',
      cookie: 'qr-staff=x',
    });
    // An unknown account, not INVALID_JSON, ORIGIN_REFUSED or SIGN_IN_REQUIRED.
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ statusCode: 404, message: 'NOT_FOUND' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses other methods and paths, and logs the route template only', async () => {
    const account = randomUUID();
    expect((await fetch(`${api.origin}/v1/hooks/payments/${account}`)).status).toBe(404);
    expect((await post(api.origin, account + '/x', '{}')).status).toBe(404);
    const logged = api.logs.filter((entry) => entry.event === 'http_request');
    expect(logged.some((entry) => entry.route === '/v1/hooks/payments/:accountId')).toBe(true);
    expect(JSON.stringify(api.logs)).not.toContain(account);
  });
});

describe('payment hooks, not configured', () => {
  const api = useApi({ config });

  it('answers 503 and stores nothing', async () => {
    expect(config.hooks).toBeNull();
    const response = await post(api.origin, randomUUID(), '{}');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ statusCode: 503, message: 'PAYMENTS_UNAVAILABLE' });
  });
});
