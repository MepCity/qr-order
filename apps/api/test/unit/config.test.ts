import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  LOCAL_ONLY_VARIABLES,
  loadConfig,
  refuseLocalOnly,
} from '../../src/config.js';

const url = 'postgresql://qr_runtime:secretvalue@127.0.0.1:5432/qr_demo';
const staffUrl = 'postgresql://qr_staff:staffsecret@127.0.0.1:5432/qr_demo';
const staff = { QR_STAFF_DATABASE: staffUrl, QR_PANEL_ORIGIN: 'https://panel.example' };

describe('loadConfig', () => {
  it('builds a typed configuration with database time limits', () => {
    const config = loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff, PORT: '4000' });
    expect(config).toMatchObject({
      mode: 'local',
      host: '127.0.0.1',
      port: 4000,
      bodyLimit: ORDER_BODY_LIMIT_BYTES,
    });
    expect(config.database).toMatchObject({ url, poolMax: 10, statementTimeoutMs: 5000 });
    expect(config.database.lockTimeoutMs).toBeGreaterThan(0);
    expect(config.database.lockTimeoutMs).toBeLessThan(config.database.statementTimeoutMs);
    expect(config.database.idleInTransactionTimeoutMs).toBeGreaterThan(
      config.database.statementTimeoutMs,
    );
    expect(Object.isFrozen(config) && Object.isFrozen(config.database)).toBe(true);
  });

  it('trusts no proxy and keeps default rate limits unless configured', () => {
    const config = loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff });
    expect(config.proxy).toEqual({ secret: null, addresses: [] });
    expect(config.rateLimits.sessionPerClient).toEqual({ capacity: 10, perMinute: 10 });
    expect(config.rateLimits.guestPerClient.capacity).toBeGreaterThan(
      config.rateLimits.sessionPerClient.capacity,
    );
  });

  it('scales rate limits and reads the proxy trust settings', () => {
    const secret = 'x'.repeat(32);
    const config = loadConfig({
      QR_MODE: 'local',
      QR_DEMO_DATABASE: url,
      ...staff,
      QR_RATE_LIMIT_FACTOR: '2',
      QR_TRUST_PROXY_SECRET: secret,
      QR_TRUST_PROXY_ADDRESSES: '127.0.0.1, ::1',
    });
    expect(config.rateLimits.sessionPerPoint).toEqual({ capacity: 60, perMinute: 60 });
    expect(config.proxy).toEqual({ secret, addresses: ['127.0.0.1', '::1'] });
  });

  it('refuses pinned proxy addresses without the secret that proves the proxy', () => {
    const run = () =>
      loadConfig({
        QR_MODE: 'local',
        QR_DEMO_DATABASE: url,
        ...staff,
        QR_TRUST_PROXY_ADDRESSES: '127.0.0.1',
      });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/QR_TRUST_PROXY_ADDRESSES.*requires QR_TRUST_PROXY_SECRET/);
  });

  it('defaults the port', () => {
    expect(loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff }).port).toBe(3180);
  });

  it.each([
    [{ QR_DEMO_DATABASE: url, ...staff }, ['QR_MODE']],
    [{ QR_MODE: 'production', QR_DEMO_DATABASE: url, ...staff }, ['QR_MODE']],
    [{ QR_MODE: 'local', ...staff }, ['QR_DEMO_DATABASE']],
    [{ QR_MODE: 'local', QR_DEMO_DATABASE: url }, ['QR_STAFF_DATABASE', 'QR_PANEL_ORIGIN']],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: 'mysql://x@127.0.0.1/db', ...staff },
      ['QR_DEMO_DATABASE'],
    ],
    [{ QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff, PORT: '70000' }, ['PORT']],
    [{}, ['QR_MODE', 'QR_DEMO_DATABASE', 'QR_STAFF_DATABASE', 'QR_PANEL_ORIGIN']],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff, QR_TRUST_PROXY_SECRET: 'short' },
      ['QR_TRUST_PROXY_SECRET'],
    ],
    [
      {
        QR_MODE: 'local',
        QR_DEMO_DATABASE: url,
        ...staff,
        QR_TRUST_PROXY_ADDRESSES: 'proxy.local',
      },
      ['QR_TRUST_PROXY_ADDRESSES'],
    ],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff, QR_RATE_LIMIT_FACTOR: '0' },
      ['QR_RATE_LIMIT_FACTOR'],
    ],
  ])('refuses to start with invalid environment %#', (env, variables) => {
    const run = () => loadConfig(env);
    expect(run).toThrow(ConfigError);
    try {
      run();
    } catch (error) {
      expect((error as ConfigError).variables).toEqual(variables);
      expect((error as Error).message).not.toContain('secretvalue');
      expect((error as Error).message).not.toContain('staffsecret');
    }
  });
});

describe('staff configuration', () => {
  const base = { QR_MODE: 'local', QR_DEMO_DATABASE: url, ...staff };

  it('uses a separate qr_staff pool and the __Host- cookie; the scrypt cost is not its to choose', () => {
    const config = loadConfig(base);
    expect(config.staff.database).toMatchObject({ url: staffUrl, poolMax: 10 });
    expect(config.staff.database.url).not.toBe(config.database.url);
    expect(config.staff.panelOrigin).toBe('https://panel.example');
    expect(config.staff.cookie).toEqual({ name: '__Host-qr-staff', secure: true });
    // The cost lives in the database (identity.kdf_policy); nothing in the environment sets it.
    expect(config.staff).not.toHaveProperty('kdf');
    expect(loadConfig({ ...base, QR_TEST_STAFF_KDF: 'cheap' }).staff).not.toHaveProperty('kdf');
    expect(config.staff.derivations.concurrency).toBe(2);
    expect(Object.isFrozen(config.staff) && Object.isFrozen(config.staff.cookie)).toBe(true);
  });

  it('keeps the 20 s stream heartbeat unless the lab shortens it locally', () => {
    expect(loadConfig(base).feed).toEqual({ heartbeatMs: 20_000 });
    expect(loadConfig({ ...base, QR_FEED_HEARTBEAT_MS: '2000' }).feed).toEqual({
      heartbeatMs: 2000,
    });
    // Never longer than production, never a busy loop.
    expect(() => loadConfig({ ...base, QR_FEED_HEARTBEAT_MS: '30000' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, QR_FEED_HEARTBEAT_MS: '10' })).toThrow(ConfigError);
  });

  it('allows the insecure cookie only locally, on a loopback http panel', () => {
    const config = loadConfig({
      ...base,
      QR_PANEL_ORIGIN: 'http://127.0.0.1:3182',
      QR_STAFF_COOKIE_INSECURE: '1',
    });
    expect(config.staff.cookie).toEqual({ name: 'qr-staff', secure: false });
  });

  it('keeps per account and client logins strict and the account-wide ceiling much larger', () => {
    const { limits } = loadConfig(base).staff;
    expect(limits.loginPerAccount.capacity).toBeGreaterThanOrEqual(
      10 * limits.loginPerAccountClient.capacity,
    );
  });

  it.each(LOCAL_ONLY_VARIABLES)('refuses %s outside local mode, before anything else', (name) => {
    const env = {
      ...base,
      QR_MODE: 'production',
      [name]: '1',
    };
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(new RegExp(name + '.*local mode only'));
    // Even when empty: the variable's presence is the mistake.
    expect(() => refuseLocalOnly({ QR_MODE: 'production', [name]: '' })).toThrow(ConfigError);
    expect(() => refuseLocalOnly({ [name]: '1' })).toThrow(ConfigError);
    expect(() => refuseLocalOnly({ QR_MODE: 'local', [name]: '1' })).not.toThrow();
  });

  it.each([
    [{ QR_PANEL_ORIGIN: 'http://panel.example' }, ['QR_PANEL_ORIGIN']],
    [{ QR_PANEL_ORIGIN: 'https://panel.example/' }, ['QR_PANEL_ORIGIN']],
    [{ QR_PANEL_ORIGIN: 'https://panel.example/admin' }, ['QR_PANEL_ORIGIN']],
    [{ QR_PANEL_ORIGIN: 'ftp://panel.example' }, ['QR_PANEL_ORIGIN']],
    [{ QR_PANEL_ORIGIN: '*' }, ['QR_PANEL_ORIGIN']],
    [{ QR_STAFF_COOKIE_INSECURE: '1' }, ['QR_STAFF_COOKIE_INSECURE']],
    [
      { QR_STAFF_COOKIE_INSECURE: '1', QR_PANEL_ORIGIN: 'http://panel.example' },
      ['QR_STAFF_COOKIE_INSECURE'],
    ],
    [{ QR_STAFF_COOKIE_INSECURE: 'true' }, ['QR_STAFF_COOKIE_INSECURE']],
    [{ QR_STAFF_DATABASE: 'http://127.0.0.1/x' }, ['QR_STAFF_DATABASE']],
  ])('refuses an unsafe staff setting %#', (extra, variables) => {
    const run = () => loadConfig({ ...base, ...extra });
    expect(run).toThrow(ConfigError);
    try {
      run();
    } catch (error) {
      expect((error as ConfigError).variables).toEqual(variables);
      expect((error as Error).message).not.toContain('staffsecret');
    }
  });

  it('validates optional QR_PAYMENTS_HOOK_BASE like the payments service', () => {
    expect(loadConfig(base).paymentsHookBase).toBeNull();
    expect(
      loadConfig({ ...base, QR_PAYMENTS_HOOK_BASE: 'https://api.example:10000' }).paymentsHookBase,
    ).toBe('https://api.example:10000');
    expect(
      loadConfig({ ...base, QR_PAYMENTS_HOOK_BASE: 'http://127.0.0.1:3180' }).paymentsHookBase,
    ).toBe('http://127.0.0.1:3180');
    for (const bad of [
      'http://api.example',
      'https://api.example/v1',
      'https://api.example/?a=1',
      'https://user:pw@api.example',
      'http://10.0.0.5:3180',
      'ftp://api.example',
      'not-a-url',
    ]) {
      const run = () => loadConfig({ ...base, QR_PAYMENTS_HOOK_BASE: bad });
      expect(run).toThrow(ConfigError);
    }
  });

  it('validates optional QR_PAYMENTS_RETURN_BASE', () => {
    expect(loadConfig(base).paymentsReturnBase).toBeNull();
    expect(
      loadConfig({ ...base, QR_PAYMENTS_RETURN_BASE: 'https://menu.example' }).paymentsReturnBase,
    ).toBe('https://menu.example');
    expect(
      loadConfig({ ...base, QR_PAYMENTS_RETURN_BASE: 'http://127.0.0.1:3181' }).paymentsReturnBase,
    ).toBe('http://127.0.0.1:3181');
    expect(
      loadConfig({ ...base, QR_PAYMENTS_RETURN_BASE: 'http://[::1]:3181' }).paymentsReturnBase,
    ).toBe('http://[::1]:3181');
    for (const bad of [
      'http://menu.example',
      'https://menu.example/',
      'https://menu.example/odeme',
      'http://10.0.0.5:3181',
      'http://menu.localhost:3181',
      'ftp://menu.example',
      'not-a-url',
    ]) {
      expect(() => loadConfig({ ...base, QR_PAYMENTS_RETURN_BASE: bad })).toThrow(ConfigError);
    }
  });
});
