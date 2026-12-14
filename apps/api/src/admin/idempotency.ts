import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../errors.js';

const uuidKey = z.uuid().transform((value) => value.toLowerCase());

/**
 * Parses an optional `Idempotency-Key` header. Normalized to lowercase UUID so uppercase and
 * lowercase spellings map to the same lock and deterministic resource id.
 */
export function parseIdempotencyKey(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const result = uuidKey.safeParse(header.trim());
  if (!result.success) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'Idempotency-Key', reason: 'must be a UUID' }],
    });
  }
  return result.data;
}

/**
 * Deterministic RFC 4122 UUID derived from (tenant, resource, idempotency key). Scoped to the
 * tenant and resource so identical keys across tenants or resource types never collide.
 */
export function idempotentResourceId(tenantId: string, resource: string, key: string): string {
  const digest = createHash('sha256')
    .update(`qr:admin:idempotency:v1:${tenantId}:${resource}:${key}`, 'utf8')
    .digest();
  // Set version 5 and RFC 4122 variant bits so PostgreSQL and standard UUID validators accept it.
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Non-blocking transaction-scoped advisory lock for an idempotent create. A concurrent duplicate
 * receives 409 IN_PROGRESS immediately instead of queuing behind an in-flight write.
 */
export async function acquireCreateLock(
  db: PoolClient,
  tenantId: string,
  resource: string,
  key: string,
): Promise<void> {
  const { rows } = await db.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
    [`admin-create:${tenantId}:${resource}:${key}`],
  );
  if (!rows[0]?.acquired) {
    throw new ApiError(409, 'IN_PROGRESS', undefined, 1);
  }
}
