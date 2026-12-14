import { MIN_UNIT_PRICE_MINOR, SECTION_ID_PATTERN, STRUCTURE_LIMITS } from '@qr/domain';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import {
  distinctIds,
  MAX_INT4,
  optionIdSchema,
  positionSchema,
  priceDeltaSchema,
  productIdSchema,
} from './menu-validation.js';
import { localizedLabelSchema } from './validation.js';

const { maxNameLength, maxNameRawLength } = STRUCTURE_LIMITS;

export type MenuBindingScope = 'branch' | 'area' | 'point';
export type MenuBindingLevel = 'BRANCH' | 'AREA' | 'POINT';

const SCOPE_TO_LEVEL: Readonly<Record<string, MenuBindingLevel>> = {
  branch: 'BRANCH',
  area: 'AREA',
  point: 'POINT',
};

const uuidSchema = z.uuid().transform((value) => value.toLowerCase());
const sectionIdSchema = z.string().regex(SECTION_ID_PATTERN, 'invalid section id');
const priceMinorSchema = z.int().min(MIN_UNIT_PRICE_MINOR).max(MAX_INT4);

const menuNameSchema = z
  .string()
  .max(maxNameRawLength, `must be at most ${maxNameRawLength} characters`)
  .refine((value) => !value.includes('\0'), 'must not contain NUL bytes')
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1, 'must not be blank')
      .max(maxNameLength, `must be at most ${maxNameLength} characters`),
  );

/** Parses a menu-binding scope (`branch`, `area`, `point`) or throws 400 INVALID_REQUEST. */
export function parseBindingScope(raw: string): {
  scope: MenuBindingScope;
  level: MenuBindingLevel;
} {
  const level = Object.hasOwn(SCOPE_TO_LEVEL, raw) ? SCOPE_TO_LEVEL[raw] : undefined;
  if (!level) {
    throw new ApiError(400, 'INVALID_REQUEST', {
      fields: [{ field: 'scope', reason: 'must be one of branch, area, point' }],
    });
  }
  return { scope: raw as MenuBindingScope, level };
}

export const createMenuBody = z.strictObject({ name: menuNameSchema });
export const updateMenuBody = z.strictObject({ name: menuNameSchema });

export const createSectionBody = z.strictObject({
  id: sectionIdSchema.optional(),
  name: localizedLabelSchema,
  position: positionSchema.optional(),
});

export const updateSectionBody = z
  .strictObject({
    name: localizedLabelSchema.optional(),
    position: positionSchema.optional(),
  })
  .refine((b) => b.name !== undefined || b.position !== undefined, {
    message: 'at least one field is required',
  });

export const reorderSectionsBody = z.strictObject({ sectionIds: distinctIds(sectionIdSchema) });

export const createMenuItemBody = z.strictObject({
  productId: productIdSchema,
  priceMinor: priceMinorSchema,
  available: z.boolean().default(true),
  position: positionSchema.optional(),
});

export const updateMenuItemBody = z
  .strictObject({
    sectionId: sectionIdSchema.optional(),
    position: positionSchema.optional(),
    priceMinor: priceMinorSchema.optional(),
    available: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.sectionId !== undefined ||
      b.position !== undefined ||
      b.priceMinor !== undefined ||
      b.available !== undefined,
    { message: 'at least one field is required' },
  );

export const reorderItemsBody = z.strictObject({ productIds: distinctIds(productIdSchema) });

export const putChoiceOverrideBody = z
  .strictObject({
    priceDeltaMinor: priceDeltaSchema.nullable().default(null),
    available: z.boolean().nullable().default(null),
  })
  .refine((b) => b.priceDeltaMinor !== null || b.available !== null, {
    message: 'at least one of priceDeltaMinor or available must be non-null',
  });

export const listOverridesQuery = z.strictObject({
  groupId: optionIdSchema.optional(),
});

export const putMenuBindingBody = z.strictObject({ menuId: uuidSchema });

export const listBindingsQuery = z.strictObject({
  scope: z.enum(['branch', 'area', 'point']).optional(),
  scopeId: uuidSchema.optional(),
  menuId: uuidSchema.optional(),
});
