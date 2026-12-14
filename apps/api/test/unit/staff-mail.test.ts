import { describe, expect, it } from 'vitest';
import { AdminLimits, memoryAdminLimiters } from '../../src/admin/admin-limits.js';
import { requireMail } from '../../src/admin/mailer.js';
import { ADMIN_LIMIT_DEFAULTS, ConfigError, loadConfig } from '../../src/config.js';
import { ApiError } from '../../src/errors.js';

describe('staff mail', () => {
  const env = {
    QR_MODE: 'local',
    QR_DEMO_DATABASE: 'postgresql://qr_runtime:x@127.0.0.1:5432/qr_demo',
    QR_STAFF_DATABASE: 'postgresql://qr_staff:x@127.0.0.1:5432/qr_demo',
    QR_PANEL_ORIGIN: 'https://panel.example',
  };

  it('is disabled unless QR_MAIL_MODE names a delivery, and then refuses to queue (503)', () => {
    expect(loadConfig(env).staff.mail).toBe('disabled');
    expect(loadConfig({ ...env, QR_MAIL_MODE: 'disabled' }).staff.mail).toBe('disabled');
    expect(loadConfig({ ...env, QR_MAIL_MODE: 'log' }).staff.mail).toBe('log');
    expect(() => loadConfig({ ...env, QR_MAIL_MODE: 'smtp' })).toThrow(ConfigError);
    const refused = (() => {
      try {
        requireMail('disabled');
        return null;
      } catch (error) {
        return error instanceof ApiError ? [error.status, error.code] : error;
      }
    })();
    expect(refused).toEqual([503, 'MAIL_DISABLED']);
    expect(() => requireMail('log')).not.toThrow();
  });
});

describe('password reset limits', () => {
  it('refuse a typed address from one client once its bucket is empty, known or not', () => {
    const limits = new AdminLimits(
      memoryAdminLimiters(ADMIN_LIMIT_DEFAULTS),
      { secret: null, addresses: [] },
      () => Promise.resolve(),
    );
    const capacity = ADMIN_LIMIT_DEFAULTS.loginPerAccountClient.capacity;
    for (let i = 0; i < capacity; i++) limits.recovery(' Kim@Example.com ', 'client-1');
    const refused = (() => {
      try {
        limits.recovery('kim@example.com', 'client-1');
        return null;
      } catch (error) {
        return error instanceof ApiError ? error.code : error;
      }
    })();
    expect(refused).toBe('RATE_LIMITED');
    // Another client, and the same address's logins, keep their own buckets.
    expect(() => limits.recovery('kim@example.com', 'client-2')).not.toThrow();
    expect(() => limits.user('some-user', 'client-1')).not.toThrow();
  });
});
