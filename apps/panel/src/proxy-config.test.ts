import { describe, expect, it } from 'vitest';
import { checkPanelConfig, isLocalMode, panelOrigins } from './proxy-config.mjs';

const SECRET = 's'.repeat(40);
const production = {
  QR_API_ORIGIN: 'http://api.internal:3180',
  QR_STOREFRONT_ORIGIN: 'https://menu.example.com',
  QR_PANEL_ORIGIN: 'https://panel.example.com',
  QR_PROXY_SECRET: SECRET,
  QR_CLIENT_ADDRESS_HEADER: 'x-edge-client-ip',
};

describe('local mode', () => {
  it('is QR_MODE=local exactly, as the API defines it', () => {
    expect(isLocalMode({ QR_MODE: 'local' })).toBe(true);
    for (const mode of [undefined, '', 'LOCAL', 'production', 'local ']) {
      expect(isLocalMode({ QR_MODE: mode })).toBe(false);
    }
  });
});

describe('panelOrigins', () => {
  it('falls back to loopback only in local mode', () => {
    expect(panelOrigins({ QR_MODE: 'local' })).toEqual({
      api: 'http://127.0.0.1:3180',
      storefront: 'http://127.0.0.1:3181',
      panel: 'http://127.0.0.1:3182',
    });
    expect(() => panelOrigins({})).toThrow(/QR_API_ORIGIN is required outside local mode/);
  });

  it('accepts bare origins: https for browser-facing ones outside local mode', () => {
    expect(panelOrigins(production)).toEqual({
      api: 'http://api.internal:3180',
      storefront: 'https://menu.example.com',
      panel: 'https://panel.example.com',
    });
    expect(
      panelOrigins({
        QR_MODE: 'local',
        QR_API_ORIGIN: 'http://127.0.0.1:4180',
        QR_STOREFRONT_ORIGIN: 'http://127.0.0.1:4181',
        QR_PANEL_ORIGIN: 'http://localhost:4182',
      }).panel,
    ).toBe('http://localhost:4182');
  });

  it.each([
    ['QR_API_ORIGIN', undefined, /QR_API_ORIGIN is required/],
    ['QR_STOREFRONT_ORIGIN', undefined, /QR_STOREFRONT_ORIGIN is required/],
    ['QR_PANEL_ORIGIN', '', /QR_PANEL_ORIGIN is required/],
    ['QR_STOREFRONT_ORIGIN', 'http://menu.example.com', /must use https/],
    ['QR_PANEL_ORIGIN', 'http://panel.example.com', /must use https/],
    ['QR_PANEL_ORIGIN', 'https://panel.example.com/', /bare origin/],
    ['QR_PANEL_ORIGIN', 'https://panel.example.com/admin', /bare origin/],
    ['QR_STOREFRONT_ORIGIN', 'https://menu.example.com?x=1', /bare origin/],
    ['QR_STOREFRONT_ORIGIN', 'https://menu.example.com#q', /bare origin/],
    ['QR_API_ORIGIN', 'http://user:pass@api.internal', /bare origin/],
    ['QR_API_ORIGIN', 'ftp://api.internal', /bare origin/],
    ['QR_API_ORIGIN', 'api.internal:3180', /bare origin/],
    ['QR_PANEL_ORIGIN', 'HTTPS://Panel.Example.com', /bare origin/],
  ])('refuses %s=%s outside local mode', (name, value, pattern) => {
    expect(() => panelOrigins({ ...production, [name]: value })).toThrow(pattern);
  });

  it('still refuses malformed origins in local mode', () => {
    expect(() =>
      panelOrigins({ QR_MODE: 'local', QR_PANEL_ORIGIN: 'http://127.0.0.1:3182/x' }),
    ).toThrow(/bare origin/);
  });
});

describe('checkPanelConfig', () => {
  it('accepts a complete production configuration and the bare local lab', () => {
    expect(() => checkPanelConfig(production)).not.toThrow();
    expect(() => checkPanelConfig({ QR_MODE: 'local' })).not.toThrow();
  });

  it('requires the proxy trust pair outside local mode', () => {
    const { QR_PROXY_SECRET: _secret, QR_CLIENT_ADDRESS_HEADER: _header, ...origins } = production;
    expect(() => checkPanelConfig(origins)).toThrow(/required outside local mode/);
    expect(() => checkPanelConfig({ ...origins, QR_PROXY_SECRET: SECRET })).toThrow(/set together/);
  });

  it('requires every origin outside local mode', () => {
    const { QR_STOREFRONT_ORIGIN: _storefront, ...rest } = production;
    expect(() => checkPanelConfig(rest)).toThrow(/QR_STOREFRONT_ORIGIN is required/);
  });
});
