import { describe, expect, it } from 'vitest';
import {
  PAYMENT_METHODS,
  SETTINGS_DEFAULTS,
  SETTINGS_LEVELS,
  PAYMENT_SETTINGS_DEFAULTS,
  checkSettingsWrite,
  orderingState,
  parseSettingsDocument,
  resolvePaymentSettings,
  resolveSettings,
  type SettingsDocument,
  type SettingsLayer,
  type SettingsLevel,
} from '../src/index.js';

const all = [...PAYMENT_METHODS];
const layer = (level: SettingsLevel, document: SettingsDocument): SettingsLayer => ({
  level,
  scopeId: level.toLowerCase(),
  document,
});
const tenant = layer('TENANT', { payment: { methods: ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] } });
// Monday 2026-12-14 12:00 in Istanbul (UTC+3, no DST).
const noon = new Date('2026-12-14T09:00:00Z');

describe('parseSettingsDocument', () => {
  it('accepts every documented key', () => {
    const document = {
      ordering: {
        enabled: true,
        staffApproval: false,
        notes: false,
        spendLimitMinor: 500000,
        serviceHours: [{ days: [1, 2, 3], open: '08:00', close: '24:00' }],
      },
      payment: { methods: ['ONLINE'] },
      visit: { mode: 'AUTO', idleMinutes: 45 },
      service: { callWaiter: true },
    };
    expect(parseSettingsDocument(document)).toEqual({ ok: true, document });
    expect(parseSettingsDocument({})).toEqual({ ok: true, document: {} });
    expect(
      parseSettingsDocument({ ordering: { spendLimitMinor: null, serviceHours: null } }).ok,
    ).toBe(true);
  });

  it.each([
    [null, 'settings'],
    [[], 'settings'],
    ['x', 'settings'],
    [{ unknown: 1 }, 'settings.unknown'],
    [{ ordering: { enable: true } }, 'ordering.enable'],
    [{ ordering: { enabled: 'yes' } }, 'ordering.enabled'],
    [{ ordering: { spendLimitMinor: 0 } }, 'ordering.spendLimitMinor'],
    [{ ordering: { spendLimitMinor: 1.5 } }, 'ordering.spendLimitMinor'],
    [{ ordering: { spendLimitMinor: 2 ** 31 } }, 'ordering.spendLimitMinor'],
    [{ ordering: { serviceHours: {} } }, 'ordering.serviceHours'],
    [{ ordering: { serviceHours: [{ days: [], open: '08:00', close: '09:00' }] } }, 'days'],
    [{ ordering: { serviceHours: [{ days: [8], open: '08:00', close: '09:00' }] } }, 'days'],
    [{ ordering: { serviceHours: [{ days: [1, 1], open: '08:00', close: '09:00' }] } }, 'days'],
    [{ ordering: { serviceHours: [{ days: [1], open: '8:00', close: '09:00' }] } }, 'open'],
    [{ ordering: { serviceHours: [{ days: [1], open: '24:00', close: '09:00' }] } }, 'open'],
    [{ ordering: { serviceHours: [{ days: [1], open: '08:00', close: '24:30' }] } }, 'close'],
    [{ ordering: { serviceHours: [{ days: [1], open: '08:00', close: '08:00' }] } }, 'differ'],
    [{ ordering: { serviceHours: [{ days: [1], open: '08:00', close: '09:00', x: 1 }] } }, 'x'],
    [{ payment: { methods: ['CASH'] } }, 'payment.methods'],
    [{ payment: { methods: ['ONLINE', 'ONLINE'] } }, 'payment.methods'],
    [{ payment: { methods: 'ONLINE' } }, 'payment.methods'],
    [{ visit: { mode: 'SOMETIMES' } }, 'visit.mode'],
    [{ visit: { idleMinutes: 1 } }, 'visit.idleMinutes'],
    [{ visit: { idleMinutes: 2000 } }, 'visit.idleMinutes'],
    [{ service: { callWaiter: 1 } }, 'service.callWaiter'],
  ])('rejects %j', (raw, fragment) => {
    const result = parseSettingsDocument(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join('\n')).toContain(fragment);
  });
});

describe('resolveSettings', () => {
  it('uses defaults when no level sets a key and closes ordering without methods', () => {
    const resolved = resolveSettings([], all);
    expect(resolved).toEqual(SETTINGS_DEFAULTS);
    expect(orderingState(resolved, noon, 'Europe/Istanbul')).toEqual({
      open: false,
      reason: 'NO_PAYMENT_METHOD',
    });
  });

  it('lets the most specific level win for preferences', () => {
    const resolved = resolveSettings(
      [
        layer('TENANT', {
          ordering: { notes: false, staffApproval: true },
          visit: { mode: 'AUTO', idleMinutes: 60 },
        }),
        layer('BRANCH', { ordering: { notes: true }, service: { callWaiter: true } }),
        layer('AREA', { visit: { mode: 'STAFF' } }),
        layer('POINT', { ordering: { staffApproval: false } }),
      ],
      all,
    );
    expect(resolved.ordering.notes).toBe(true);
    expect(resolved.ordering.staffApproval).toBe(false);
    expect(resolved.visit).toEqual({ mode: 'STAFF', idleMinutes: 60 });
    expect(resolved.service.callWaiter).toBe(true);
  });

  it('ANDs ordering.enabled: any disabled level closes everything beneath', () => {
    const enabled = (...documents: SettingsDocument[]) =>
      resolveSettings(
        documents.map((document, i) => layer(SETTINGS_LEVELS[i] ?? 'POINT', document)),
        all,
      ).ordering.enabled;
    expect(enabled({}, {}, {}, {})).toBe(true);
    expect(enabled({ ordering: { enabled: true } }, {}, {}, { ordering: { enabled: true } })).toBe(
      true,
    );
    // A child cannot re-open what a parent closed, at any depth.
    expect(enabled({}, { ordering: { enabled: false } }, {}, { ordering: { enabled: true } })).toBe(
      false,
    );
    expect(enabled({ ordering: { enabled: false } }, { ordering: { enabled: true } })).toBe(false);
    expect(enabled({}, {}, {}, { ordering: { enabled: false } })).toBe(false);
  });

  it('applies the lowest spend limit; null or absent defines none at that level', () => {
    const limit = (...documents: SettingsDocument[]) =>
      resolveSettings(
        documents.map((document, i) => layer(SETTINGS_LEVELS[i] ?? 'POINT', document)),
        all,
      ).ordering.spendLimitMinor;
    expect(limit({}, {})).toBe(null);
    expect(limit({ ordering: { spendLimitMinor: 100000 } }, {})).toBe(100000);
    // null below a limit does not remove it.
    expect(
      limit({ ordering: { spendLimitMinor: 100000 } }, { ordering: { spendLimitMinor: null } }),
    ).toBe(100000);
    // A child may lower the limit but never raise it.
    expect(
      limit(
        { ordering: { spendLimitMinor: 100000 } },
        { ordering: { spendLimitMinor: 50000 } },
        { ordering: { spendLimitMinor: 80000 } },
      ),
    ).toBe(50000);
    expect(limit({}, {}, {}, { ordering: { spendLimitMinor: 30000 } })).toBe(30000);
  });

  it('only narrows payment methods and keeps the most specific order', () => {
    const garden = resolveSettings(
      [tenant, layer('AREA', { payment: { methods: ['ONLINE'] } })],
      all,
    );
    expect(garden.payment.methods).toEqual(['ONLINE']);
    const room = resolveSettings(
      [tenant, layer('AREA', { payment: { methods: ['ROOM_CHARGE', 'ONLINE'] } })],
      all,
    );
    expect(room.payment.methods).toEqual(['ROOM_CHARGE', 'ONLINE']);
    // A child naming a method the tenant does not allow cannot add it.
    const widened = resolveSettings(
      [
        tenant,
        layer('BRANCH', { payment: { methods: ['PAY_LATER'] } }),
        layer('POINT', { payment: { methods: ['PAY_LATER', 'ON_DELIVERY', 'ONLINE'] } }),
      ],
      all,
    );
    expect(widened.payment.methods).toEqual(['PAY_LATER']);
    // A level that omits the key inherits the list above unchanged.
    expect(resolveSettings([tenant, layer('POINT', {})], all).payment.methods).toEqual([
      'ONLINE',
      'PAY_LATER',
      'ROOM_CHARGE',
    ]);
  });

  it('intersects capabilities last and closes ordering when nothing remains', () => {
    const resolved = resolveSettings([tenant], ['PAY_LATER', 'ON_DELIVERY']);
    expect(resolved.payment.methods).toEqual(['PAY_LATER']);
    const none = resolveSettings(
      [tenant, layer('AREA', { payment: { methods: ['ONLINE'] } })],
      ['PAY_LATER'],
    );
    expect(none.payment.methods).toEqual([]);
    expect(orderingState(none, noon, 'Europe/Istanbul')).toEqual({
      open: false,
      reason: 'NO_PAYMENT_METHOD',
    });
    const empty = resolveSettings([tenant, layer('POINT', { payment: { methods: [] } })], all);
    expect(empty.payment.methods).toEqual([]);
  });

  it('closes ordering with a reason instead of throwing on an unknown time zone', () => {
    const resolved = resolveSettings(
      [
        tenant,
        layer('BRANCH', {
          ordering: { serviceHours: [{ days: [1], open: '08:00', close: '09:00' }] },
        }),
      ],
      all,
    );
    expect(orderingState(resolved, noon, 'Mars/Olympus')).toEqual({
      open: false,
      reason: 'TIME_ZONE_INVALID',
    });
    expect(orderingState(resolveSettings([tenant], all), noon, 'Mars/Olympus')).toEqual({
      open: false,
      reason: 'TIME_ZONE_INVALID',
    });
  });

  it('reports a disabled point before anything else', () => {
    const resolved = resolveSettings(
      [tenant, layer('POINT', { ordering: { enabled: false } })],
      [],
    );
    expect(orderingState(resolved, noon, 'Europe/Istanbul')).toEqual({
      open: false,
      reason: 'ORDERING_DISABLED',
    });
  });

  it('applies service hours in the branch time zone', () => {
    const hours = layer('BRANCH', {
      ordering: { serviceHours: [{ days: [1, 2, 3, 4, 5], open: '08:00', close: '11:30' }] },
    });
    const resolved = resolveSettings([tenant, hours], all);
    // 12:00 in Istanbul is after closing; the same instant is 10:00 in London.
    expect(orderingState(resolved, noon, 'Europe/Istanbul')).toEqual({
      open: false,
      reason: 'OUTSIDE_SERVICE_HOURS',
    });
    expect(orderingState(resolved, noon, 'Europe/London')).toEqual({ open: true });
    const cleared = resolveSettings(
      [tenant, hours, layer('POINT', { ordering: { serviceHours: null } })],
      all,
    );
    expect(orderingState(cleared, noon, 'Europe/Istanbul')).toEqual({ open: true });
  });

  it('refuses layers out of order', () => {
    expect(() => resolveSettings([layer('AREA', {}), layer('BRANCH', {})], all)).toThrow();
    expect(() => resolveSettings([layer('AREA', {}), layer('AREA', {})], all)).toThrow();
  });

  it('freezes the result', () => {
    const resolved = resolveSettings([tenant], all);
    expect(Object.isFrozen(resolved) && Object.isFrozen(resolved.payment.methods)).toBe(true);
  });
});

describe('checkSettingsWrite', () => {
  const capabilities = ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] as const;

  it('accepts a child that narrows its parent', () => {
    expect(
      checkSettingsWrite({
        level: 'AREA',
        document: { payment: { methods: ['ONLINE'] } },
        ancestors: [tenant],
        capabilities,
      }),
    ).toEqual([]);
  });

  it('rejects a child that widens its parent, naming the extra methods', () => {
    expect(
      checkSettingsWrite({
        level: 'POINT',
        document: { payment: { methods: ['ONLINE', 'PAY_LATER'] } },
        ancestors: [tenant, layer('AREA', { payment: { methods: ['ONLINE'] } })],
        capabilities,
      }),
    ).toEqual([{ code: 'WIDENS_PARENT', methods: ['PAY_LATER'] }]);
  });

  it('rejects methods the tenant cannot process, at any level', () => {
    expect(
      checkSettingsWrite({
        level: 'TENANT',
        document: { payment: { methods: ['ONLINE', 'ON_DELIVERY'] } },
        ancestors: [],
        capabilities,
      }),
    ).toEqual([{ code: 'UNSUPPORTED_METHOD', methods: ['ON_DELIVERY'] }]);
  });

  it('rejects invalid documents and misplaced ancestors', () => {
    const invalid = checkSettingsWrite({
      level: 'AREA',
      document: { payment: { methods: ['CASH'] } },
      ancestors: [],
      capabilities,
    });
    expect(invalid[0]?.code).toBe('INVALID_DOCUMENT');
    expect(
      checkSettingsWrite({
        level: 'BRANCH',
        document: {},
        ancestors: [layer('AREA', {})],
        capabilities,
      }),
    ).toEqual([{ code: 'LEVEL_ORDER' }]);
  });

  it('rejects re-opening ordering beneath a level that disabled it', () => {
    const closedBranch = layer('BRANCH', { ordering: { enabled: false } });
    expect(
      checkSettingsWrite({
        level: 'POINT',
        document: { ordering: { enabled: true } },
        ancestors: [tenant, closedBranch],
        capabilities,
      }),
    ).toEqual([{ code: 'REOPENS_PARENT' }]);
    // Disabling again, or saying nothing, is fine.
    for (const document of [{ ordering: { enabled: false } }, { ordering: { notes: true } }])
      expect(
        checkSettingsWrite({
          level: 'POINT',
          document,
          ancestors: [tenant, closedBranch],
          capabilities,
        }),
      ).toEqual([]);
  });

  it('rejects a spend limit above the lowest inherited one, accepts lower or none', () => {
    const ancestors = [
      layer('TENANT', { ordering: { spendLimitMinor: 90000 } }),
      layer('BRANCH', { ordering: { spendLimitMinor: 60000 } }),
    ];
    const write = (spendLimitMinor: number | null) =>
      checkSettingsWrite({
        level: 'AREA',
        document: { ordering: { spendLimitMinor } },
        ancestors,
        capabilities,
      });
    expect(write(70000)).toEqual([{ code: 'RAISES_PARENT_LIMIT', parentLimitMinor: 60000 }]);
    expect(write(60000)).toEqual([]);
    expect(write(10000)).toEqual([]);
    expect(write(null)).toEqual([]);
    expect(
      checkSettingsWrite({
        level: 'AREA',
        document: { ordering: { spendLimitMinor: 999999 } },
        ancestors: [tenant],
        capabilities,
      }),
    ).toEqual([]);
  });

  it('accepts documents without payment methods anywhere in the chain', () => {
    expect(
      checkSettingsWrite({
        level: 'POINT',
        document: { ordering: { enabled: false } },
        ancestors: [tenant],
        capabilities: [],
      }),
    ).toEqual([]);
  });
});

describe('online payment settings (stage G)', () => {
  const capabilities = ['ONLINE', 'PAY_LATER', 'ROOM_CHARGE'] as const;

  it('parse within their bounds only', () => {
    const document = { payment: { online: true, minAmountMinor: 500, timeoutMinutes: 10 } };
    expect(parseSettingsDocument(document)).toEqual({ ok: true, document });
    for (const payment of [
      { online: 'yes' },
      { minAmountMinor: 0 },
      { minAmountMinor: 10_000_001 },
      { minAmountMinor: 1.5 },
      { timeoutMinutes: 4 },
      { timeoutMinutes: 31 },
    ])
      expect(parseSettingsDocument({ payment }).ok).toBe(false);
  });

  it('are off by default, on only where no level turns them off', () => {
    expect(resolvePaymentSettings([])).toEqual(PAYMENT_SETTINGS_DEFAULTS);
    expect(PAYMENT_SETTINGS_DEFAULTS.online).toBe(false);
    const on = layer('TENANT', { payment: { online: true, minAmountMinor: 200 } });
    expect(resolvePaymentSettings([on])).toMatchObject({ online: true, minAmountMinor: 200 });
    expect(
      resolvePaymentSettings([
        on,
        layer('BRANCH', { payment: { timeoutMinutes: 20 } }),
        layer('POINT', { payment: { minAmountMinor: 1000 } }),
      ]),
    ).toEqual({ online: true, minAmountMinor: 1000, timeoutMinutes: 20 });
    expect(
      resolvePaymentSettings([
        layer('TENANT', { payment: { online: false } }),
        layer('POINT', { payment: { online: true } }),
      ]).online,
    ).toBe(false);
    expect(Object.isFrozen(resolvePaymentSettings([on]))).toBe(true);
  });

  it('cannot be turned back on beneath a level that turned them off', () => {
    const off = layer('TENANT', { payment: { online: false } });
    expect(
      checkSettingsWrite({
        level: 'BRANCH',
        document: { payment: { online: true } },
        ancestors: [off],
        capabilities,
      }),
    ).toEqual([{ code: 'REOPENS_PARENT' }]);
    expect(
      checkSettingsWrite({
        level: 'BRANCH',
        document: { payment: { online: false, timeoutMinutes: 5 } },
        ancestors: [off],
        capabilities,
      }),
    ).toEqual([]);
  });
});
