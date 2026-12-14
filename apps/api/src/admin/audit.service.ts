import { z } from 'zod';
import { ApiError, notFound } from '../errors.js';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, type Page } from './pagination.js';
import type { StaffDatabase } from './staff-database.js';
import { requirePermission } from './staff-errors.js';
import { parseAdmin } from './validation.js';

export const AUDIT_ACTIONS = ['INSERT', 'UPDATE', 'DELETE'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Maximum allowed span between `from` and `to` filters (90 days). */
export const MAX_AUDIT_RANGE_MS = 90 * 24 * 60 * 60 * 1000;

const MIN_TIMESTAMP_MS = Date.UTC(2000, 0, 1);
const MAX_TIMESTAMP_MS = Date.UTC(2100, 0, 1);
const ENTITY_PATTERN = /^[a-z][a-z_]{0,62}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,256}$/;
const MICRO_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const POSITIVE_BIGINT = /^[1-9][0-9]{0,18}$/;

export interface AuditActorDto {
  readonly id: string;
  readonly displayName: string | null;
}

export interface AuditEntryDto {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: AuditActorDto | null;
  readonly action: AuditAction;
  readonly entity: string;
  readonly entityId: string;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  readonly correlationId: string | null;
}

export interface AuditCursorPosition {
  readonly occurredAt: string;
  readonly id: string;
}

const isoTimestamp = z
  .string()
  .pipe(z.iso.datetime({ offset: true }))
  .refine((value) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= MIN_TIMESTAMP_MS && ms <= MAX_TIMESTAMP_MS;
  }, 'must be a valid ISO-8601 timestamp with timezone between 2000 and 2100');

export const auditListQuery = z
  .strictObject({
    entity: z.string().regex(ENTITY_PATTERN, 'must be a valid table name').optional(),
    entityId: z
      .string()
      .refine((value) => !value.includes('\0'), 'must not contain NUL bytes')
      .transform((value) => value.trim())
      .pipe(z.string().min(1, 'must not be blank').max(300, 'must be at most 300 characters'))
      .optional(),
    actorId: z
      .uuid()
      .transform((value) => value.toLowerCase())
      .optional(),
    action: z.enum(AUDIT_ACTIONS).optional(),
    from: isoTimestamp.optional(),
    to: isoTimestamp.optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]*$/, 'must be a positive integer')
      .transform((value) => Number(value))
      .pipe(z.int().min(1).max(MAX_PAGE_LIMIT))
      .default(DEFAULT_PAGE_LIMIT),
    cursor: z.string().min(1).max(256).optional(),
  })
  .superRefine((query, ctx) => {
    if (query.from && query.to) {
      const fromMs = Date.parse(query.from);
      const toMs = Date.parse(query.to);
      if (fromMs > toMs) {
        ctx.issues.push({
          code: 'custom',
          path: ['from'],
          message: 'must be earlier than or equal to `to`',
          input: query.from,
        });
      } else if (toMs - fromMs > MAX_AUDIT_RANGE_MS) {
        ctx.issues.push({
          code: 'custom',
          path: ['to'],
          message: 'time range must not exceed 90 days',
          input: query.to,
        });
      }
    }
  });

const auditCursorPayload = z.strictObject({
  v: z.literal(1),
  t: z
    .string()
    .regex(MICRO_ISO)
    .refine((value) => Number.isFinite(Date.parse(value))),
  i: z.string().regex(POSITIVE_BIGINT),
});

export function encodeAuditCursor(occurredAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ v: 1, t: occurredAt, i: id }), 'utf8').toString('base64url');
}

export function decodeAuditCursor(raw: string): AuditCursorPosition {
  if (!BASE64URL.test(raw)) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'cursor', reason: 'invalid cursor' }],
    });
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'cursor', reason: 'invalid cursor' }],
    });
  }
  const result = auditCursorPayload.safeParse(parsedJson);
  if (!result.success) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'cursor', reason: 'invalid cursor' }],
    });
  }
  return { occurredAt: result.data.t, id: result.data.i };
}

interface AuditLogRow {
  id: string;
  occurred_at: Date;
  cursor_ts: string;
  actor_id: string | null;
  action: AuditAction;
  entity: string;
  entity_id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  correlation_id: string | null;
}

interface MemberNameRow {
  user_id: string;
  display_name: string;
}

const AUDIT_COLS = [
  'id::text AS id',
  'occurred_at',
  `to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts`,
  'actor_id',
  'action',
  'entity',
  'entity_id',
  'before',
  'after',
  'correlation_id',
].join(', ');

/**
 * Reads `identity.audit_log` for the active tenant (OWNER only, `audit.read`).
 * Active member display names are resolved via `identity.list_members()` (also OWNER-only);
 * revoked or external actors retain their `id` with `displayName: null`.
 */
export class AuditService {
  constructor(private readonly db: StaffDatabase) {}

  list(
    token: string | undefined,
    rawQuery: unknown,
    correlation?: string,
  ): Promise<Page<AuditEntryDto>> {
    return this.db.withStaff(token, correlation, async (db, context) => {
      requirePermission(context, 'audit.read');
      const tenantId = context.tenantId;
      if (tenantId === null) throw notFound('NOT_FOUND');

      const query = parseAdmin(auditListQuery, rawQuery);
      const cursor = query.cursor ? decodeAuditCursor(query.cursor) : undefined;

      const params: unknown[] = [tenantId];
      const where: string[] = ['tenant_id = $1'];

      if (query.entity !== undefined) {
        params.push(query.entity);
        where.push(`entity = $${params.length}`);
      }
      if (query.entityId !== undefined) {
        params.push(query.entityId);
        where.push(`entity_id = $${params.length}`);
      }
      if (query.actorId !== undefined) {
        params.push(query.actorId);
        where.push(`actor_id = $${params.length}::uuid`);
      }
      if (query.action !== undefined) {
        params.push(query.action);
        where.push(`action = $${params.length}`);
      }
      if (query.from !== undefined) {
        params.push(query.from);
        where.push(`occurred_at >= $${params.length}::timestamptz`);
      }
      if (query.to !== undefined) {
        params.push(query.to);
        where.push(`occurred_at <= $${params.length}::timestamptz`);
      }
      if (cursor !== undefined) {
        params.push(cursor.occurredAt, cursor.id);
        where.push(
          `(occurred_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::bigint)`,
        );
      }

      params.push(query.limit + 1);
      const { rows } = await db.query<AuditLogRow>(
        `SELECT ${AUDIT_COLS} FROM identity.audit_log
         WHERE ${where.join(' AND ')}
         ORDER BY occurred_at DESC, id DESC
         LIMIT $${params.length}`,
        params,
      );

      const hasMore = rows.length > query.limit;
      const slice = hasMore ? rows.slice(0, query.limit) : rows;
      const last = slice.at(-1);

      const displayNames = new Map<string, string>();
      if (slice.some((row) => row.actor_id !== null)) {
        const members = await db.query<MemberNameRow>(
          'SELECT user_id, display_name FROM identity.list_members()',
        );
        for (const member of members.rows) {
          displayNames.set(member.user_id, member.display_name);
        }
      }

      return {
        items: slice.map((row) => ({
          id: row.id,
          occurredAt: row.occurred_at.toISOString(),
          actor:
            row.actor_id === null
              ? null
              : { id: row.actor_id, displayName: displayNames.get(row.actor_id) ?? null },
          action: row.action,
          entity: row.entity,
          entityId: row.entity_id,
          before: row.before,
          after: row.after,
          correlationId: row.correlation_id,
        })),
        nextCursor: hasMore && last ? encodeAuditCursor(last.cursor_ts, last.id) : null,
      };
    });
  }
}
