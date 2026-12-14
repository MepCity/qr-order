import { passwordProblem, type PasswordProblem } from '@qr/domain';
import type { ClientBase } from 'pg';
import { deriveStaffKey, newStaffSalt, readStaffKdf } from './staff-password.js';

export interface FirstOwner {
  readonly tenantId: string;
  readonly email: string;
  readonly displayName: string;
  readonly password: string;
}

export class WeakPasswordError extends Error {
  constructor(readonly problem: PasswordProblem) {
    super('Password refused: ' + problem);
    this.name = 'WeakPasswordError';
  }
}

/**
 * Creates the first OWNER of a tenant (identity.create_first_owner, qr_owner only). Refuses when
 * the tenant already has staff (memberships_first_owner): everybody after the first owner is
 * invited (K4). Refuses an address that already has an account (staff_users_email_exists), so an
 * existing user's password is never replaced here. The password is hashed with the database's
 * cost policy; only the salt and the derived key reach the database.
 */
export async function createFirstOwner(client: ClientBase, owner: FirstOwner): Promise<string> {
  const problem = passwordProblem(owner.password, owner.email);
  if (problem) throw new WeakPasswordError(problem);
  const kdf = await readStaffKdf(client);
  const salt = newStaffSalt();
  const key = await deriveStaffKey(owner.password, salt, kdf);
  const { rows } = await client.query<{ id: string }>(
    'SELECT identity.create_first_owner($1, $2, $3, $4, $5) AS id',
    [owner.tenantId, owner.email, owner.displayName, salt, key],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('create_first_owner returned nothing');
  return id;
}
