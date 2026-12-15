import { generateSealingKeyPair } from '@qr/payments';
import { describe, expect, it } from 'vitest';
import { PaymentsConfigError, loadPaymentsConfig } from '../../src/payments/config.js';
import {
  InjectedCrash,
  LEASE_MARGIN_MS,
  eachLimited,
  leaseAllows,
  leaseOf,
  safeReference,
  type StepContext,
} from '../../src/payments/context.js';
import type { BoundProvider } from '@qr/payments/service';
import { buildRegistry } from '../../src/payments/main.js';

const pair = generateSealingKeyPair(2);
const env = {
  QR_MODE: 'local',
  QR_PAYMENTS_DATABASE: 'postgresql://qr_payments:secretpw@127.0.0.1:5432/qr_demo',
  QR_PAYMENTS_PRIVATE_KEYS: pair.privateKey,
  QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:3181',
  QR_PAYMENTS_HOOK_BASE: 'http://127.0.0.1:3180',
};

const refused = (extra: Record<string, string | undefined>) => {
  try {
    loadPaymentsConfig({ ...env, ...extra });
  } catch (error) {
    if (error instanceof PaymentsConfigError) return error;
    throw error;
  }
  return null;
};

describe('payments service configuration', () => {
  it('reads keys, origins and defaults', () => {
    const config = loadPaymentsConfig(env);
    expect([...config.keys.keys()]).toEqual([2]);
    expect(config).toMatchObject({
      returnBase: 'http://127.0.0.1:3181',
      hookBase: 'http://127.0.0.1:3180',
      simulatorOrigin: null,
      leaseSeconds: 60,
      httpTimeoutMs: 10_000,
    });
    // iyzico's sandbox adapter is always registered (its platform switch decides); no LIVE one.
    expect(buildRegistry(config).size).toBe(1);
    expect(buildRegistry(config).get('SIMULATOR', 'TEST')).toBeUndefined();
    expect(buildRegistry(config).get('IYZICO', 'TEST')).toBeDefined();
    expect(buildRegistry(config).get('IYZICO', 'LIVE')).toBeUndefined();
    expect(config.iyzicoReporting).toBe(false);
    expect(buildRegistry(config).get('IYZICO', 'TEST')?.capabilities).toMatchObject({
      refundLookup: false,
      list: false,
      cancel: false,
    });
    const reporting = loadPaymentsConfig({ ...env, QR_IYZICO_REPORTING: 'on' });
    expect(reporting.iyzicoReporting).toBe(true);
    expect(buildRegistry(reporting).get('IYZICO', 'TEST')?.capabilities.refundLookup).toBe(true);
    const sim = loadPaymentsConfig({ ...env, QR_SIMULATOR_ORIGIN: 'http://127.0.0.1:4555' });
    expect(buildRegistry(sim).get('SIMULATOR', 'TEST')).toBeDefined();
    expect(buildRegistry(sim).get('SIMULATOR', 'LIVE')).toBeUndefined();
    // Refund lookups: claimed unless the lab turns them off (decision 60's staff path).
    expect(sim.simulatorRefundLookup).toBe(true);
    expect(buildRegistry(sim).get('SIMULATOR', 'TEST')?.capabilities.refundLookup).toBe(true);
    const noLookup = loadPaymentsConfig({
      ...env,
      QR_SIMULATOR_ORIGIN: 'http://127.0.0.1:4555',
      QR_SIMULATOR_REFUND_LOOKUP: 'off',
    });
    expect(noLookup.simulatorRefundLookup).toBe(false);
    expect(buildRegistry(noLookup).get('SIMULATOR', 'TEST')?.capabilities.refundLookup).toBe(false);
  });

  it('keeps old keys for rotation', () => {
    const next = generateSealingKeyPair(3);
    const config = loadPaymentsConfig({
      ...env,
      QR_PAYMENTS_PRIVATE_KEYS: pair.privateKey + ',' + next.privateKey,
    });
    expect([...config.keys.keys()].sort()).toEqual([2, 3]);
  });

  it.each([
    [{ QR_PAYMENTS_DATABASE: 'postgresql://qr_staff:x@127.0.0.1/qr' }, 'QR_PAYMENTS_DATABASE'],
    [{ QR_PAYMENTS_PRIVATE_KEYS: pair.publicKey }, 'QR_PAYMENTS_PRIVATE_KEYS'],
    [{ QR_PAYMENTS_PRIVATE_KEYS: undefined }, 'QR_PAYMENTS_PRIVATE_KEYS'],
    [{ QR_MODE: 'production' }, 'QR_PAYMENTS_RETURN_BASE'],
    [{ QR_PAYMENTS_HOOK_BASE: 'https://api.example.com/v1' }, 'QR_PAYMENTS_HOOK_BASE'],
    [{ QR_PAYMENTS_HOOK_BASE: 'https://user:pw@api.example.com' }, 'QR_PAYMENTS_HOOK_BASE'],
    [{ QR_SIMULATOR_ORIGIN: 'http://10.0.0.5:4555' }, 'QR_SIMULATOR_ORIGIN'],
    // Only with a simulator, and only on or off.
    [{ QR_SIMULATOR_REFUND_LOOKUP: 'off' }, 'QR_SIMULATOR_REFUND_LOOKUP'],
    [
      { QR_SIMULATOR_ORIGIN: 'http://127.0.0.1:4555', QR_SIMULATOR_REFUND_LOOKUP: 'no' },
      'QR_SIMULATOR_REFUND_LOOKUP',
    ],
    [{ QR_IYZICO_REPORTING: 'yes' }, 'QR_IYZICO_REPORTING'],
    [{ QR_PAYMENTS_BATCH_SIZE: '101' }, 'QR_PAYMENTS_BATCH_SIZE'],
    [{ QR_PAYMENTS_LEASE_SECONDS: '4' }, 'QR_PAYMENTS_LEASE_SECONDS'],
    [{ QR_PAYMENTS_HTTP_TIMEOUT_MS: '30000' }, 'QR_PAYMENTS_LEASE_SECONDS'],
    // A read with its retries (three tries of 20 s and the pauses) does not fit in 40 s.
    [
      { QR_PAYMENTS_HTTP_TIMEOUT_MS: '20000', QR_PAYMENTS_LEASE_SECONDS: '40' },
      'QR_PAYMENTS_LEASE_SECONDS',
    ],
  ])('refuses %o', (extra, name) => {
    const error = refused(extra);
    expect(error?.variables).toContain(name);
    expect(String(error)).not.toContain(pair.privateKey.slice(3, 40));
    expect(String(error)).not.toContain('secretpw');
  });

  it('accepts https origins outside local mode, the simulator never', () => {
    const production = {
      ...env,
      QR_MODE: 'production',
      QR_PAYMENTS_RETURN_BASE: 'https://shop.example.com',
      QR_PAYMENTS_HOOK_BASE: 'https://api.example.com',
    };
    expect(loadPaymentsConfig(production).returnBase).toBe('https://shop.example.com');
    expect(
      refused({ ...production, QR_SIMULATOR_ORIGIN: 'http://127.0.0.1:4555' })?.variables,
    ).toEqual(['QR_SIMULATOR_ORIGIN']);
  });
});

describe('service helpers', () => {
  it('runs at most `limit` at once and stops taking work after a crash', async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      done.push(n);
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const taken: number[] = [];
    await expect(
      eachLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
        taken.push(n);
        await Promise.resolve();
        if (n === 2) throw new InjectedCrash('payment:called');
      }),
    ).rejects.toBeInstanceOf(InjectedCrash);
    expect(taken.length).toBeLessThan(6);
  });

  it('counts a lease from before the claim, less a margin, and refuses a call it would not cover', () => {
    let now = 1_000;
    const ctx = { monotonic: () => now } as unknown as StepContext;
    const provider = {
      worstCaseMs: (kind: 'read' | 'write') => (kind === 'read' ? 3_100 : 1_500),
    } as unknown as BoundProvider;
    const lease = leaseOf({ claim_token: 'token', lease_ms: 5_000 }, 1_000);
    expect(lease).toEqual({ token: 'token', until: 6_000 - LEASE_MARGIN_MS });
    expect(leaseAllows(ctx, lease, provider, 'read')).toBe(true);
    now = 2_000;
    expect(leaseAllows(ctx, lease, provider, 'read')).toBe(false);
    expect(leaseAllows(ctx, lease, provider, 'write')).toBe(true);
    now = 4_000;
    expect(leaseAllows(ctx, lease, provider, 'write')).toBe(false);
    // A row without a lease (a report) allows nothing.
    expect(
      leaseAllows(ctx, leaseOf({ claim_token: null, lease_ms: null }, 0), provider, 'write'),
    ).toBe(false);
  });

  it('passes only database-fit provider references', () => {
    expect(safeReference('simpay_abc')).toBe('simpay_abc');
    expect(safeReference('has space')).toBeNull();
    expect(safeReference('x'.repeat(129))).toBeNull();
    expect(safeReference('')).toBeNull();
    expect(safeReference(null)).toBeNull();
  });
});
