import { PAYMENT_LIMITS, PAYMENT_STATES } from '@qr/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { callOp } from './operations-validation.js';
import type { Page } from './pagination.js';

const BASE64URL = /^[A-Za-z0-9_-]{1,256}$/;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A business day as `YYYY-MM-DD`, a real calendar date between 2000 and 2100. */
export const businessDaySchema = z.string().refine((value) => {
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}, 'must be a valid YYYY-MM-DD calendar date');

const limitField = z
  .string()
  .regex(/^[1-9][0-9]*$/, 'must be a positive integer')
  .transform((value) => Number(value))
  .pipe(z.int().min(PAYMENT_LIMITS.pageSize.min).max(PAYMENT_LIMITS.pageSize.max))
  .default(PAYMENT_LIMITS.pageSize.default);

const cursorField = z.string().min(1).max(256).optional();

/**
 * `state`, repeated (`?state=A&state=B`) or comma-separated (`?state=A,B`): known payment states
 * (PAYMENT_STATES), each at most once in the result.
 */
const statesField = z
  .union([z.string().max(128), z.array(z.string().max(128)).max(2 * PAYMENT_STATES.length)])
  .transform((value) => [
    ...new Set((Array.isArray(value) ? value : [value]).flatMap((v) => v.split(','))),
  ])
  .pipe(z.array(z.enum(PAYMENT_STATES)).min(1))
  .optional();

export const branchLedgerListQuery = z.strictObject({
  day: businessDaySchema.optional(),
  limit: limitField,
  cursor: cursorField,
});

const uuidField = z
  .uuid()
  .transform((value) => value.toLowerCase())
  .optional();

/** `day` omitted: the branch's business day now, unless `visitId` is given (then every day). */
export const paymentListQuery = branchLedgerListQuery.extend({
  state: statesField,
  visitId: uuidField,
});

/**
 * `level=account`: only the findings about the account alone (no branch), every day; it takes no
 * `paymentId`, `branchId` or `day`.
 */
export const findingsListQuery = z
  .strictObject({
    limit: limitField,
    cursor: cursorField,
    paymentId: uuidField,
    branchId: uuidField,
    day: businessDaySchema.optional(),
    level: z.literal('account').optional(),
  })
  .refine(
    (q) =>
      q.level === undefined ||
      (q.paymentId === undefined && q.branchId === undefined && q.day === undefined),
    { path: ['level'], message: 'takes no paymentId, branchId or day' },
  );

export interface LedgerCursorPosition {
  readonly createdAt: string;
  readonly id: string;
}

const ledgerCursorPayload = z.strictObject({
  v: z.literal(1),
  t: z
    .string()
    .pipe(z.iso.datetime({ offset: true }))
    .refine((value) => Number.isFinite(Date.parse(value))),
  i: z.uuid(),
});

const invalidCursor = () =>
  new ApiError(400, 'INVALID_REQUEST', {
    fields: [{ field: 'cursor', reason: 'invalid cursor' }],
  });

/** The opaque cursor of a ledger list: the last row's createdAt and id, as the function gave them. */
export function encodeLedgerCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ v: 1, t: createdAt, i: id }), 'utf8').toString('base64url');
}

/** Decodes a ledger list cursor, or 400 INVALID_REQUEST on any tampering. */
export function decodeLedgerCursor(raw: string): LedgerCursorPosition {
  if (!BASE64URL.test(raw)) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  const result = ledgerCursorPayload.safeParse(parsed);
  if (!result.success) throw invalidCursor();
  return { createdAt: result.data.t, id: result.data.i };
}

/** A page as the ledger list functions return it (`{items, next}` and what comes with it). */
export type RawLedgerPage<T, E extends object = object> = E & {
  readonly items: readonly T[];
  readonly next: LedgerCursorPosition | null;
};

/**
 * Calls a ledger list function and answers its page, with whatever else the function answers
 * beside it (`E`, e.g. list_payments' `seq`). `sql` takes the cursor's time and id as its
 * parameters `$1` and `$2` (NULL for the first page); `params` follow from `$3`.
 */
export async function ledgerPage<T, E extends object = object>(
  db: PoolClient,
  sql: string,
  cursor: string | undefined,
  params: readonly unknown[],
): Promise<Page<T> & E> {
  const position = cursor === undefined ? undefined : decodeLedgerCursor(cursor);
  const raw = await callOp<RawLedgerPage<T, E>>(db, sql, [
    position?.createdAt ?? null,
    position?.id ?? null,
    ...params,
  ]);
  const { next, ...rest } = raw;
  return {
    ...rest,
    nextCursor: next ? encodeLedgerCursor(next.createdAt, next.id) : null,
  } as Page<T> & E;
}
