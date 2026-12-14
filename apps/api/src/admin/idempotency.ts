import { createHash } from 'node:crypto';
import { canonicalJson } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError, conflict } from '../errors.js';

const uuidKey = z.uuid().transform((value) => value.toLowerCase());

/**
 * Parses an optional `Idempotency-Key` header. Normalized to lowercase UUID so uppercase and
 * lowercase spellings are the same key.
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
 * Parses a mandatory `Idempotency-Key` header (refund requests: a lost answer must never become a
 * second refund). Missing: 400 INVALID_REQUEST naming the header.
 */
export function requireIdempotencyKey(header: string | undefined): string {
  const key = parseIdempotencyKey(header);
  if (key === undefined) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'Idempotency-Key', reason: 'required' }],
    });
  }
  return key;
}

/** The outcome of a key: nothing to replay (create, then `record`), or the row to answer with. */
export interface CreateRequest {
  /** The resource id an earlier request with this key and this digest created. */
  readonly replay: string | undefined;
  /** Records the new row under the key, in the create's transaction. */
  record(resourceId: string): Promise<void>;
}

const NO_KEY: CreateRequest = { replay: undefined, record: () => Promise.resolve() };

/**
 * One mechanism for every admin create (0008_admin_requests.sql). Without a key: nothing. With
 * one: a non-blocking transaction lock on (tenant, key), so a concurrent duplicate gets 409
 * IN_PROGRESS at once; then the recorded request, if any. The same resource and digest (route
 * parameters and parsed body) replays the recorded row; anything else is 409 REQUEST_KEY_REUSED.
 * A key is remembered for 24 hours. The created row's id never depends on the key: a key is not
 * a way to name, or to reach, a row (a caller-chosen id that exists is a plain 409 CONFLICT).
 */
export async function beginCreate(
  db: PoolClient,
  tenantId: string,
  resource: string,
  key: string | undefined,
  request: { readonly params: object; readonly body: unknown },
): Promise<CreateRequest> {
  if (key === undefined) return NO_KEY;
  const { rows: locked } = await db.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired',
    [`admin-create:${tenantId}:${key}`],
  );
  if (!locked[0]?.acquired) throw new ApiError(409, 'IN_PROGRESS', undefined, 1);
  const digest = createHash('sha256')
    .update(canonicalJson({ resource, params: request.params, body: request.body ?? null }))
    .digest();
  const { rows } = await db.query<{ resource: string; digest: Buffer; resource_id: string }>(
    'SELECT resource, digest, resource_id FROM admin_requests WHERE tenant_id = $1 AND key = $2',
    [tenantId, key],
  );
  const recorded = rows[0];
  if (recorded) {
    if (recorded.resource !== resource || !recorded.digest.equals(digest))
      throw conflict('REQUEST_KEY_REUSED');
    return { replay: recorded.resource_id, record: () => Promise.resolve() };
  }
  return {
    replay: undefined,
    record: async (resourceId) => {
      await db.query(
        `INSERT INTO admin_requests (tenant_id, key, resource, digest, resource_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, key, resource, digest, resourceId],
      );
    },
  };
}
