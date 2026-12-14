import {
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  PRODUCT_ID_PATTERN,
  STATION_PATTERN,
  MENU_LIMITS,
  TAX_RATE_BP,
} from '@qr/domain';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { paginationQueryFields, type CursorPosition } from './pagination.js';
import { localizedTextSchema } from './localized-text.js';

export const MAX_INT4 = 2_147_483_647;
const { maxGroupsPerProduct, maxSelectionsPerLine } = OPTION_LIMITS;

export const productIdSchema = z.string().regex(PRODUCT_ID_PATTERN, 'invalid product id');
export const optionIdSchema = z.string().regex(OPTION_ID_PATTERN, 'invalid option id');
export const positionSchema = z.int().min(0).max(MAX_INT4);
export const priceDeltaSchema = z.int().min(0).max(MAX_INT4);
const stationSchema = z.string().regex(STATION_PATTERN, 'invalid station key');
const taxRateSchema = z.int().min(TAX_RATE_BP.min).max(TAX_RATE_BP.max);

const BASE64URL = /^[A-Za-z0-9_-]{1,256}$/;
const MICRO_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Decodes an opaque keyset cursor whose id is a text slug matching `pattern`. */
export function decodeSlugCursor(raw: string, pattern: RegExp): CursorPosition {
  const invalid = () =>
    new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'cursor', reason: 'invalid cursor' }],
    });
  if (!BASE64URL.test(raw)) throw invalid();
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  const schema = z.strictObject({
    v: z.literal(1),
    t: z
      .string()
      .regex(MICRO_ISO)
      .refine((value) => Number.isFinite(Date.parse(value))),
    i: z.string().regex(pattern),
  });
  const result = schema.safeParse(parsedJson);
  if (!result.success) throw invalid();
  return { createdAt: result.data.t, id: result.data.i };
}

/** Parses a slug path parameter against `pattern` or throws 400 INVALID_REQUEST. */
export function parseSlug(raw: string, pattern: RegExp, field = 'id'): string {
  if (!pattern.test(raw)) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field, reason: 'invalid identifier' }],
    });
  }
  return raw;
}

export const distinctIds = (schema: z.ZodType<string>, max?: number) => {
  const base = max === undefined ? z.array(schema) : z.array(schema).max(max);
  return base.refine((list) => new Set(list).size === list.length, 'must contain distinct ids');
};

const {
  maxNameLength,
  maxNameRawLength,
  maxDescriptionLength,
  maxDescriptionRawLength,
  maxLocales,
} = MENU_LIMITS;

/** A product, section, group or choice name (MENU_LIMITS). */
export const menuLabelSchema = localizedTextSchema({
  maxLength: maxNameLength,
  maxRawLength: maxNameRawLength,
  maxLocales,
});

/** A product description (MENU_LIMITS). */
export const localizedDescriptionSchema = localizedTextSchema({
  maxLength: maxDescriptionLength,
  maxRawLength: maxDescriptionRawLength,
  maxLocales,
});

export const archivedQuery = z.strictObject({ archived: paginationQueryFields.archived });

/** GET /v1/admin/products: a page, optionally only products whose name contains `q`. */
export const productListQuery = z.strictObject({
  ...paginationQueryFields,
  q: z
    .string()
    .max(maxNameRawLength, `must be at most ${maxNameRawLength} characters`)
    .refine((value) => !value.includes('\0'), 'must not contain NUL bytes')
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, 'must not be blank')
        .max(maxNameLength, `must be at most ${maxNameLength} characters`),
    )
    .optional(),
});
export const paginatedListQuery = z.strictObject({ ...paginationQueryFields });

export const createProductBody = z.strictObject({
  id: productIdSchema.optional(),
  name: menuLabelSchema,
  description: localizedDescriptionSchema.nullable().default(null),
  taxRateBp: taxRateSchema,
  station: stationSchema,
});

export const updateProductBody = z
  .strictObject({
    name: menuLabelSchema.optional(),
    description: localizedDescriptionSchema.nullable().optional(),
    taxRateBp: taxRateSchema.optional(),
    station: stationSchema.optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.description !== undefined ||
      b.taxRateBp !== undefined ||
      b.station !== undefined,
    { message: 'at least one field is required' },
  );

export const putProductOptionGroupsBody = z.strictObject({
  groupIds: distinctIds(optionIdSchema, maxGroupsPerProduct),
});

export const createOptionGroupBody = z
  .strictObject({
    id: optionIdSchema.optional(),
    name: menuLabelSchema,
    min: z.int().min(0).max(maxSelectionsPerLine),
    max: z.int().min(1).max(maxSelectionsPerLine),
  })
  .superRefine((body, ctx) => {
    if (body.max < Math.max(body.min, 1)) {
      ctx.issues.push({
        code: 'custom',
        path: ['max'],
        message: 'must be at least max(min, 1)',
        input: body.max,
      });
    }
  });

export const updateOptionGroupBody = z
  .strictObject({
    name: menuLabelSchema.optional(),
    min: z.int().min(0).max(maxSelectionsPerLine).optional(),
    max: z.int().min(1).max(maxSelectionsPerLine).optional(),
  })
  .refine((b) => b.name !== undefined || b.min !== undefined || b.max !== undefined, {
    message: 'at least one field is required',
  });

export const createOptionChoiceBody = z.strictObject({
  id: optionIdSchema.optional(),
  name: menuLabelSchema,
  position: positionSchema.optional(),
  priceDeltaMinor: priceDeltaSchema.default(0),
  productId: productIdSchema.nullable().default(null),
  available: z.boolean().default(true),
});

export const updateOptionChoiceBody = z
  .strictObject({
    name: menuLabelSchema.optional(),
    position: positionSchema.optional(),
    priceDeltaMinor: priceDeltaSchema.optional(),
    productId: productIdSchema.nullable().optional(),
    available: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.position !== undefined ||
      b.priceDeltaMinor !== undefined ||
      b.productId !== undefined ||
      b.available !== undefined,
    { message: 'at least one field is required' },
  );

export const reorderChoicesBody = z.strictObject({ choiceIds: distinctIds(optionIdSchema) });
