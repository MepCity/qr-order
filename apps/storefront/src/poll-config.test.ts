import { describe, expect, it } from 'vitest';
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
