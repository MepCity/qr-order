import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { GUEST_POLL_MAX_MS, guestPollMs, guestRuntime } from './poll-config.mjs';

describe('guest poll interval override (QR_GUEST_POLL_MS)', () => {
  it('is absent by default: the production schedule applies', () => {
    expect(guestPollMs({})).toBeUndefined();
    expect(guestPollMs({ QR_MODE: 'local' })).toBeUndefined();
  });

  it('is taken in local mode only, within bounds', () => {
    expect(guestPollMs({ QR_MODE: 'local', QR_GUEST_POLL_MS: '1000' })).toBe(1000);
    for (const bad of ['', '10', '20000', '1e3', '-5', 'fast'])
      expect(() => guestPollMs({ QR_MODE: 'local', QR_GUEST_POLL_MS: bad })).toThrow();
    expect(GUEST_POLL_MAX_MS).toBe(10_000);
  });

  it('refuses the setting outside local mode, even empty', () => {
    for (const mode of [undefined, 'production', 'LOCAL'])
      for (const value of ['1000', ''])
        expect(() => guestPollMs({ QR_MODE: mode, QR_GUEST_POLL_MS: value })).toThrow(
          /local mode only/,
        );
  });
});

describe('guest runtime settings', () => {
  it('marks local mode only for QR_MODE=local and carries the lab poll interval', () => {
    expect(guestRuntime({})).toEqual({ pollMs: undefined, localMode: false });
    expect(guestRuntime({ QR_MODE: 'production' })).toEqual({
      pollMs: undefined,
      localMode: false,
    });
    expect(guestRuntime({ QR_MODE: 'LOCAL' })).toEqual({ pollMs: undefined, localMode: false });
    expect(guestRuntime({ QR_MODE: 'local', QR_GUEST_POLL_MS: '500' })).toEqual({
      pollMs: 500,
      localMode: true,
    });
  });
});

describe('the lab storefront (M-1)', () => {
  it('runs in local mode in every lab mode, so the simulator page may be opened', () => {
    // The lab script is outside this package, so it is loaded in a child Node process.
    const labEnv = new URL('../../../scripts/lab-env.mjs', import.meta.url).href;
    const program = `import { labWebEnv } from ${JSON.stringify(labEnv)};
      process.stdout.write(JSON.stringify(labWebEnv({ NODE_ENV: 'production' }, 'http://127.0.0.1:4180')));`;
    const env = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' }),
    ) as Record<string, string | undefined>;
    expect(env.QR_MODE).toBe('local');
    expect(env.QR_API_ORIGIN).toBe('http://127.0.0.1:4180');
    expect(guestRuntime(env).localMode).toBe(true);
  });
});
