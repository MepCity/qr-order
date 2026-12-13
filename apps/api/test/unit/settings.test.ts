import { describe, expect, it } from 'vitest';
import { orderingStatus, pointSettings, publicSettings } from '../../src/settings.js';

const tenant = {
  level: 'TENANT' as const,
  scopeId: 't',
  document: { payment: { methods: ['ONLINE', 'PAY_LATER'] } },
};
const area = {
  level: 'AREA' as const,
  scopeId: 'a',
  document: { payment: { methods: ['PAY_LATER'] } },
};
const facts = {
  timeZone: 'Europe/Istanbul',
  hasMenu: true,
  visitAvailable: true,
  at: new Date('2026-12-13T12:00:00Z'),
};

describe('pointSettings', () => {
  it('resolves the chain and derives a 32-character content version', () => {
    const s = pointSettings([tenant, area], ['ONLINE', 'PAY_LATER']);
    expect(s.valid).toBe(true);
    expect(s.resolved.payment.methods).toEqual(['PAY_LATER']);
    expect(s.version).toMatch(/^[a-f0-9]{32}$/);
    expect(pointSettings([tenant, area], ['PAY_LATER', 'ONLINE']).version).toBe(s.version);
    expect(pointSettings([tenant], ['ONLINE', 'PAY_LATER']).version).not.toBe(s.version);
    expect(
      pointSettings([tenant, { ...area, scopeId: 'b' }], ['ONLINE', 'PAY_LATER']).version,
    ).not.toBe(s.version);
    expect(pointSettings([tenant, area], ['ONLINE']).version).not.toBe(s.version);
  });

  it('closes ordering instead of skipping an invalid document', () => {
    const s = pointSettings(
      [tenant, { ...area, document: { payment: { methods: 'ALL' } } }],
      ['ONLINE'],
    );
    expect(s.valid).toBe(false);
    expect(orderingStatus({ ...facts, settings: s })).toEqual({
      open: false,
      reason: 'SETTINGS_INVALID',
    });
    expect(publicSettings(s, { open: false, reason: 'SETTINGS_INVALID' }).payment.methods).toEqual(
      [],
    );
  });
});

describe('orderingStatus', () => {
  const open = pointSettings([tenant], ['ONLINE', 'PAY_LATER']);
  it('reports settings reasons before a missing menu or visit', () => {
    const disabled = pointSettings(
      [{ ...tenant, document: { ordering: { enabled: false } } }],
      ['ONLINE'],
    );
    expect(orderingStatus({ ...facts, settings: disabled, hasMenu: false })).toEqual({
      open: false,
      reason: 'ORDERING_DISABLED',
    });
    expect(
      orderingStatus({ ...facts, settings: open, hasMenu: false, visitAvailable: false }),
    ).toEqual({ open: false, reason: 'NO_MENU' });
    expect(orderingStatus({ ...facts, settings: open, visitAvailable: false })).toEqual({
      open: false,
      reason: 'POINT_CLOSED',
    });
    expect(orderingStatus({ ...facts, settings: open })).toEqual({ open: true });
    expect(publicSettings(open, { open: true }).payment.methods).toEqual(['ONLINE', 'PAY_LATER']);
  });

  it('closes ordering with a reason when the stored time zone is unknown', () => {
    expect(orderingStatus({ ...facts, settings: open, timeZone: 'Mars/Olympus' })).toEqual({
      open: false,
      reason: 'TIME_ZONE_INVALID',
    });
  });
});
