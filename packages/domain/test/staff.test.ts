import { describe, expect, it } from 'vitest';
import {
  PASSWORD_LIMITS,
  STAFF_ACTIONS,
  STAFF_ROLES,
  can,
  isStaffRole,
  passwordProblem,
  permissionsOf,
} from '../src/index.js';

describe('can', () => {
  it('gives the owner everything, the manager no staff or audit access, staff reads and runs the floor', () => {
    expect(permissionsOf('OWNER')).toEqual([...STAFF_ACTIONS]);
    expect(permissionsOf('MANAGER')).toEqual([
      'catalog.read',
      'orders.read',
      'orders.manage',
      'orders.void',
      'orders.settle',
      'stations.write',
      'structure.write',
      'settings.write',
      'menu.write',
      // Stage G (docs/tahsilat.md "Yetkiler"): managers read payments and refund; only the owner
      // configures the payment account.
      'payments.read',
      'payments.refund',
    ]);
    expect(can('MANAGER', 'payments.configure')).toBe(false);
    expect(can('OWNER', 'payments.configure')).toBe(true);
    expect(can('STAFF', 'payments.read')).toBe(false);
    // Stage E (docs/operasyon.md): staff accept, move tickets and answer calls; voids, money and
    // station setup stay with managers.
    expect(permissionsOf('STAFF')).toEqual(['catalog.read', 'orders.read', 'orders.manage']);
  });

  it('allows nothing without a role', () => {
    for (const action of STAFF_ACTIONS) {
      expect(can(null, action)).toBe(false);
      expect(can(undefined, action)).toBe(false);
    }
    expect(permissionsOf(null)).toEqual([]);
  });

  it('never lets a lower role do what a higher one cannot', () => {
    const rank = (role: (typeof STAFF_ROLES)[number]) =>
      STAFF_ROLES.length - STAFF_ROLES.indexOf(role);
    for (const action of STAFF_ACTIONS)
      for (const a of STAFF_ROLES)
        for (const b of STAFF_ROLES)
          if (rank(a) < rank(b) && can(a, action))
            expect({ a, b, action, ok: can(b, action) }).toEqual({ a, b, action, ok: true });
  });

  it('recognises role names exactly', () => {
    expect(STAFF_ROLES.every(isStaffRole)).toBe(true);
    for (const value of ['owner', 'ADMIN', '', null, 1]) expect(isStaffRole(value)).toBe(false);
  });
});

describe('passwordProblem', () => {
  it('counts code points after NFC between the limits', () => {
    expect(passwordProblem('a1b2c3d4e5f')).toBe('TOO_SHORT');
    expect(passwordProblem('a1b2c3d4e5f6')).toBeNull();
    // Twelve decomposed "ş" (s + combining cedilla, 24 units) are twelve characters after NFC.
    expect(passwordProblem('ş'.normalize('NFD').repeat(6) + 'k9x!m2')).toBeNull();
    expect(passwordProblem('🍰'.repeat(11))).toBe('TOO_SHORT');
    const longest = 'x7'.repeat(PASSWORD_LIMITS.maxCodePoints / 2);
    expect(passwordProblem(longest)).toBeNull();
    expect(passwordProblem(longest + 'y')).toBe('TOO_LONG');
  });

  it('refuses common passwords in any letter case and a single repeated character', () => {
    for (const weak of ['Password1234', 'QWERTY123456', 'galatasaray1905', 'aaaaaaaaaaaaaa'])
      expect(passwordProblem(weak)).toBe('TOO_COMMON');
  });

  it('refuses a password built on the e-mail address', () => {
    expect(passwordProblem('ayse.yilmaz-2026', 'Ayse.Yilmaz@example.com')).toBe('CONTAINS_EMAIL');
    expect(passwordProblem('kahve-demlik-77', 'ali@example.com')).toBeNull();
  });
});
