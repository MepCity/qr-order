import { randomBytes, scrypt } from 'node:crypto';
import { normalizePassword } from '@qr/domain';
import type { ClientBase } from 'pg';

/** scrypt cost of a staff password: N = 2^logN, block size r, parallelism p. */
export interface StaffKdf {
  readonly logN: number;
  readonly r: number;
  readonly p: number;
}

/**
 * The cost lives in the database (identity.kdf_policy, 2^17/8/1 = 128 MiB per derivation by
 * default): new and changed passwords and every decoy use it; an account hashed with an older cost
 * is rehashed at its next login. readStaffKdf reads it.
 */
export async function readStaffKdf(client: ClientBase): Promise<StaffKdf> {
  const { rows } = await client.query<{ kdf_log_n: number; kdf_r: number; kdf_p: number }>(
    'SELECT kdf_log_n, kdf_r, kdf_p FROM identity.kdf_policy()',
  );
  const row = rows[0];
  const kdf = row && { logN: row.kdf_log_n, r: row.kdf_r, p: row.kdf_p };
  if (!kdf || !isStaffKdf(kdf)) throw new Error('identity.kdf_policy() returned no valid cost');
  return kdf;
}
/** Node refuses scrypt beyond `maxmem`; its 32 MiB default is too small for 128 MiB costs. */
export const STAFF_KDF_MAX_MEMORY = 256 * 1024 * 1024;
export const STAFF_SALT_BYTES = 16;
export const STAFF_KEY_BYTES = 32;

/**
 * Parameters the database accepts (staff_users CHECKs): never trust a stored value blindly, a
 * corrupted row must not make the API allocate gigabytes.
 */
export function isStaffKdf(value: StaffKdf): boolean {
  const { logN, r, p } = value;
  return (
    Number.isInteger(logN) &&
    Number.isInteger(r) &&
    Number.isInteger(p) &&
    logN >= 10 &&
    logN <= 20 &&
    r >= 1 &&
    r <= 32 &&
    p >= 1 &&
    p <= 4 &&
    128 * 2 ** logN * r <= 128 * 1024 * 1024
  );
}

export const newStaffSalt = (): Buffer => randomBytes(STAFF_SALT_BYTES);

/** The verifier of `password`: scrypt over its NFC form. */
export function deriveStaffKey(password: string, salt: Buffer, kdf: StaffKdf): Promise<Buffer> {
  if (!isStaffKdf(kdf)) return Promise.reject(new RangeError('Unsupported scrypt parameters'));
  return new Promise((resolve, reject) =>
    scrypt(
      normalizePassword(password),
      salt,
      STAFF_KEY_BYTES,
      { N: 2 ** kdf.logN, r: kdf.r, p: kdf.p, maxmem: STAFF_KDF_MAX_MEMORY },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

/** 256 random bits, base64url without padding: always 43 characters. */
export const STAFF_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const generateStaffToken = (): string => randomBytes(32).toString('base64url');
export const isStaffToken = (value: unknown): value is string =>
  typeof value === 'string' && STAFF_TOKEN_PATTERN.test(value);
