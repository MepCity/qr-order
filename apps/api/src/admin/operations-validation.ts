import { OPERATION_LIMITS, SETTLEMENT_METHODS } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError, notFound } from '../errors.js';
import { parseAdmin } from './validation.js';

const MAX_INT4 = 2_147_483_647;
const MAX_BIGINT = 9_223_372_036_854_775_807n;
const MIN_TIMESTAMP_MS = Date.UTC(2000, 0, 1);
const MAX_TIMESTAMP_MS = Date.UTC(2100, 0, 1);
const ROUTING_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,31}$/;
const NON_NEG_INT = /^(0|[1-9][0-9]{0,18})$/;
const POS_INT = /^[1-9][0-9]{0,9}$/;

const uuidSchema = z.uuid().transform((value) => value.toLowerCase());

const noNul = (value: string) => !value.includes('\0');

const trimmedText = (max: number, maxRaw: number) =>
  z
    .string()
    .max(maxRaw, `must be at most ${maxRaw} characters`)
    .refine(noNul, 'must not contain NUL bytes')
    .transform((value) => value.trim())
    .pipe(z.string().min(1, 'must not be blank').max(max, `must be at most ${max} characters`));

const stationName = trimmedText(
  OPERATION_LIMITS.stationNameMaxLength,
  OPERATION_LIMITS.stationNameMaxLength * 4,
);
const stationPosition = z.int().min(0).max(999);
const routingKey = z.string().regex(ROUTING_KEY_PATTERN, 'must match routing key format');

const reasonText = trimmedText(
  OPERATION_LIMITS.reasonMaxLength,
  OPERATION_LIMITS.reasonMaxLength * 4,
);

const optionalReasonText = z
  .string()
  .max(
    OPERATION_LIMITS.reasonMaxLength * 4,
    `must be at most ${OPERATION_LIMITS.reasonMaxLength * 4} characters`,
  )
  .refine(noNul, 'must not contain NUL bytes')
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .max(
        OPERATION_LIMITS.reasonMaxLength,
        `must be at most ${OPERATION_LIMITS.reasonMaxLength} characters`,
      ),
  )
  .transform((value) => (value.length === 0 ? null : value))
  .nullable()
  .optional()
  .default(null);

const optionalReference = trimmedText(
  OPERATION_LIMITS.referenceMaxLength,
  OPERATION_LIMITS.referenceMaxLength * 4,
)
  .nullable()
  .optional()
  .default(null);

const isoTimestamp = z
  .string()
  .pipe(z.iso.datetime({ offset: true }))
  .refine((value) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= MIN_TIMESTAMP_MS && ms <= MAX_TIMESTAMP_MS;
  }, 'must be a valid ISO-8601 timestamp with timezone');

export const createStationBody = z.strictObject({
  name: stationName,
  position: stationPosition.default(0),
});

export const updateStationBody = z
  .strictObject({
    name: stationName.optional(),
    position: stationPosition.optional(),
  })
  .refine((body) => body.name !== undefined || body.position !== undefined, {
    message: 'at least one field is required',
  });

export const setStationRouteBody = z.strictObject({
  areaId: uuidSchema.nullable().default(null),
  routingKey: routingKey.nullable().default(null),
  stationId: uuidSchema,
});

export const deleteStationRouteQuery = z.strictObject({
  areaId: uuidSchema.optional(),
  routingKey: routingKey.optional(),
});

export const stockOutBody = z.strictObject({
  until: isoTimestamp.nullable().optional().default(null),
});

export const reasonBody = z.strictObject({
  reason: reasonText,
});

export const settlementBody = z.strictObject({
  method: z.enum(SETTLEMENT_METHODS),
  amountMinor: z.int().min(1),
  reference: optionalReference,
  force: z.boolean().optional().default(false),
});

export const roomApprovalBody = z.strictObject({
  reference: optionalReference,
});

export const openVisitBody = z.strictObject({
  mode: z.enum(['STAFF', 'STAY']),
});

export const closeVisitBody = z.strictObject({
  reason: optionalReasonText,
  force: z.boolean().optional().default(false),
});

export const boardQuery = z.strictObject({
  station: uuidSchema.optional(),
});

export const feedQuery = z.strictObject({
  after: z
    .string()
    .refine(
      (value) => NON_NEG_INT.test(value) && BigInt(value) <= MAX_BIGINT,
      'must be a non-negative integer',
    )
    .default('0'),
  limit: z
    .string()
    .regex(POS_INT, 'must be a positive integer')
    .transform((value) => Number(value))
    .pipe(z.int().min(1).max(OPERATION_LIMITS.feedPageMax))
    .default(OPERATION_LIMITS.feedPageDefault),
});

export const streamQuery = z.strictObject({
  after: z
    .string()
    .refine(
      (value) => NON_NEG_INT.test(value) && BigInt(value) <= MAX_BIGINT,
      'must be a non-negative integer',
    )
    .optional(),
});

/** Parses an optional body, treating an omitted body as `{}` while rejecting non-objects. */
export function parseOptionalBody<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  return parseAdmin(schema, raw === undefined ? {} : raw);
}

/** Parses a ticket item number (`itemNo`, positive 32-bit integer) from a path segment. */
export function parseItemNo(raw: string): number {
  if (!POS_INT.test(raw)) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'itemNo', reason: 'must be a positive integer' }],
    });
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_INT4) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'itemNo', reason: `must be an integer between 1 and ${MAX_INT4}` }],
    });
  }
  return value;
}

/** Parses a non-negative 64-bit feed sequence number (from `Last-Event-ID` or `?after=`). */
export function parseSeq(raw: string, field: string): bigint {
  const trimmed = raw.trim();
  if (!NON_NEG_INT.test(trimmed)) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field, reason: 'must be a non-negative integer' }],
    });
  }
  const value = BigInt(trimmed);
  if (value > MAX_BIGINT) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field, reason: 'must be a non-negative 64-bit integer' }],
    });
  }
  return value;
}

export interface VersionedEntity {
  readonly version: number;
}

/** Runs one operations contract function (`SELECT fn(...) AS r`), mapping NULL to 404 NOT_FOUND. */
export async function callOp<T>(
  db: PoolClient,
  sql: string,
  params: readonly unknown[],
): Promise<T> {
  const { rows } = await db.query<{ r: T | null }>(sql, [...params]);
  const value = rows[0]?.r;
  if (value === null || value === undefined) throw notFound('NOT_FOUND');
  return value;
}
