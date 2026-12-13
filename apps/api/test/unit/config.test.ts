import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config.js';

const url = 'postgresql://qr_runtime:secretvalue@127.0.0.1:5432/qr_demo';

describe('loadConfig', () => {
  it('builds a typed configuration with database time limits', () => {
    const config = loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url, PORT: '4000' });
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
    const config = loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url });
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
        QR_TRUST_PROXY_ADDRESSES: '127.0.0.1',
      });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/QR_TRUST_PROXY_ADDRESSES.*requires QR_TRUST_PROXY_SECRET/);
  });

  it('defaults the port', () => {
    expect(loadConfig({ QR_MODE: 'local', QR_DEMO_DATABASE: url }).port).toBe(3180);
  });

  it.each([
    [{ QR_DEMO_DATABASE: url }, ['QR_MODE']],
    [{ QR_MODE: 'production', QR_DEMO_DATABASE: url }, ['QR_MODE']],
    [{ QR_MODE: 'local' }, ['QR_DEMO_DATABASE']],
    [{ QR_MODE: 'local', QR_DEMO_DATABASE: 'mysql://x@127.0.0.1/db' }, ['QR_DEMO_DATABASE']],
    [{ QR_MODE: 'local', QR_DEMO_DATABASE: url, PORT: '70000' }, ['PORT']],
    [{}, ['QR_MODE', 'QR_DEMO_DATABASE']],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: url, QR_TRUST_PROXY_SECRET: 'short' },
      ['QR_TRUST_PROXY_SECRET'],
    ],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: url, QR_TRUST_PROXY_ADDRESSES: 'proxy.local' },
      ['QR_TRUST_PROXY_ADDRESSES'],
    ],
    [
      { QR_MODE: 'local', QR_DEMO_DATABASE: url, QR_RATE_LIMIT_FACTOR: '0' },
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
    }
  });
});
