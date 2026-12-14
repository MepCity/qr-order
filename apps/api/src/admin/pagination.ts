import { z } from 'zod';
import { ApiError } from '../errors.js';

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

export const ARCHIVED_MODES = ['exclude', 'include', 'only'] as const;
export type ArchivedMode = (typeof ARCHIVED_MODES)[number];

export interface CursorPosition {
  /** Microsecond-precision UTC ISO timestamp formatted by PostgreSQL (`to_char(..., '...US"Z"')`). */
  readonly createdAt: string;
  readonly id: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface CursorRow {
  readonly id: string;
  readonly cursor_ts: string;
}

const BASE64URL = /^[A-Za-z0-9_-]{1,256}$/;
const MICRO_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const cursorPayload = z.strictObject({
  v: z.literal(1),
  t: z
    .string()
    .regex(MICRO_ISO)
    .refine((value) => Number.isFinite(Date.parse(value))),
  i: z.uuid(),
});

/** Encodes a stable keyset position as an opaque base64url cursor. */
export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ v: 1, t: createdAt, i: id }), 'utf8').toString('base64url');
}

/** Decodes an opaque pagination cursor or throws 400 INVALID_REQUEST on any tampering/corruption. */
export function decodeCursor(raw: string): CursorPosition {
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
  const result = cursorPayload.safeParse(parsedJson);
  if (!result.success) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'cursor', reason: 'invalid cursor' }],
    });
  }
  return { createdAt: result.data.t, id: result.data.i };
}

/** Strict Zod fields shared by every paginated list endpoint. */
export const paginationQueryFields = {
  archived: z.enum(ARCHIVED_MODES).default('exclude'),
  limit: z
    .string()
    .regex(/^[1-9][0-9]*$/, 'must be a positive integer')
    .transform((value) => Number(value))
    .pipe(z.int().min(1).max(MAX_PAGE_LIMIT))
    .default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(256).optional(),
} as const;

/** SQL predicate for the archived filter, using a fixed column expression (never user input). */
export function archivedPredicate(mode: ArchivedMode): string | undefined {
  switch (mode) {
    case 'exclude':
      return 'archived_at IS NULL';
    case 'only':
      return 'archived_at IS NOT NULL';
    case 'include':
      return undefined;
  }
}

/** Slices a `limit + 1` query result into a page and its opaque next cursor. */
export function buildPage<R extends CursorRow, T>(
  rows: readonly R[],
  limit: number,
  map: (row: R) => T,
): Page<T> {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice.at(-1);
  return {
    items: slice.map(map),
    nextCursor: hasMore && last ? encodeCursor(last.cursor_ts, last.id) : null,
  };
}
