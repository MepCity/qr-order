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
      bodyLimit: '64kb',
    });
    expect(config.database).toMatchObject({ url, poolMax: 10, statementTimeoutMs: 5000 });
    expect(config.database.lockTimeoutMs).toBeGreaterThan(0);
    expect(config.database.lockTimeoutMs).toBeLessThan(config.database.statementTimeoutMs);
    expect(config.database.idleInTransactionTimeoutMs).toBeGreaterThan(
      config.database.statementTimeoutMs,
    );
    expect(Object.isFrozen(config) && Object.isFrozen(config.database)).toBe(true);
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
