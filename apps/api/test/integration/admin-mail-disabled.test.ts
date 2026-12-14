import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminCall, createMember, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { fixture } from './support.js';

// QR_MAIL_MODE=disabled: nothing would deliver the mail, so nothing is queued.
const { api, su } = useAdminApi({ mail: 'disabled' });

describe('staff mail switched off', () => {
  it('refuses invitations and password resets with 503 MAIL_DISABLED and stores neither', async () => {
    const { tenant } = await fixture(api);
    const owner = await createOwner(api, tenant);
    const { token } = await loginStaff(api, owner);
    const email = `kapali-${randomUUID().slice(0, 8)}@example.com`;
    const invited = await adminCall(api, 'POST', 'invitations', {
      cookie: token,
      body: { email, role: 'STAFF' },
    });
    expect([invited.status, invited.data.message]).toEqual([503, 'MAIL_DISABLED']);
    const person = await createMember(su, tenant, 'STAFF');
    const reset = await adminCall(api, 'POST', 'auth/password-reset/request', {
      body: { email: person.email },
    });
    expect([reset.status, reset.data.message]).toEqual([503, 'MAIL_DISABLED']);
    const stored = await su.query(
      `SELECT (SELECT count(*) FROM identity.invitations WHERE email = $1)::int AS invitations,
              (SELECT count(*) FROM identity.password_resets WHERE user_id = $2)::int AS resets`,
      [email, person.id],
    );
    expect(stored.rows).toEqual([{ invitations: 0, resets: 0 }]);
    // Everything else works as usual.
    expect((await adminCall(api, 'GET', 'invitations', { cookie: token })).status).toBe(200);
  });
});
