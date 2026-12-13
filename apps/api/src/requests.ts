import { z } from 'zod';
import {
  CURRENCIES,
  MIN_UNIT_PRICE_MINOR,
  NOTE_RAW_MAX_LENGTH,
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  ORDER_LIMITS,
  PAYMENT_METHODS,
  PRODUCT_ID_MAX_LENGTH,
  normalizeNote,
} from '@qr/domain';
import { badRequest } from './errors.js';

/**
 * A note as sent, at most NOTE_RAW_MAX_LENGTH UTF-16 units before normalisation (so that no valid
 * body exceeds ORDER_BODY_LIMIT_BYTES), then normalised and bounded in code points.
 */
const note = z
  .string()
  .max(NOTE_RAW_MAX_LENGTH)
  .transform((raw, ctx) => {
    try {
      return normalizeNote(raw);
    } catch {
      ctx.issues.push({ code: 'custom', message: 'INVALID_NOTE', input: raw });
      return z.NEVER;
    }
  })
  .default('');

/** `?locale=` on the menu: a well-formed tag; whether the branch offers it is decided later. */
export const localeQuery = z
  .string()
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z]{2})?$/)
  .optional();
/**
 * Idempotency-Key and order ids: a UUID in any letter case, normalised to lower case here so
 * that both spellings of one key take the same advisory lock (orders.ts) and find the same round.
 */
export const requestKey = z.uuid().transform((value) => value.toLowerCase());

const optionId = z.string().regex(OPTION_ID_PATTERN);
const { maxGroupsPerProduct, maxSelectionsPerLine } = OPTION_LIMITS;

/**
 * What the guest chose for one line. The shape and the overall size are checked here (400);
 * whether the groups and choices fit the product is a 422 INVALID_SELECTION from the order.
 */
const selections = z
  .array(
    z.strictObject({
      groupId: optionId,
      choiceIds: z.array(optionId).max(maxSelectionsPerLine),
    }),
  )
  .max(maxGroupsPerProduct)
  .refine((list) => list.reduce((n, s) => n + s.choiceIds.length, 0) <= maxSelectionsPerLine)
  .default([]);

const line = z.strictObject({
  productId: z
    .string()
    .min(1)
    .max(PRODUCT_ID_MAX_LENGTH)
    .regex(/^[a-z0-9-]+$/),
  expectedUnitMinor: z.int().min(MIN_UNIT_PRICE_MINOR),
  quantity: z.int().min(ORDER_LIMITS.minQuantity).max(ORDER_LIMITS.maxQuantity),
  note,
  selections,
});

// The same product may appear on several lines (e.g. different notes or guests' shares);
// each line is priced and stored separately.
export const basket = z.strictObject({
  payment: z.enum(PAYMENT_METHODS),
  /** The settings version the guest saw in the menu (`settings.version`). */
  policyVersion: z.string().regex(/^[a-f0-9]{32}$/),
  /** The currency the guest saw the prices in (menu `currency`); the branch's must still match. */
  currency: z.enum(CURRENCIES),
  note,
  items: z.array(line).min(ORDER_LIMITS.minLines).max(ORDER_LIMITS.maxLines),
});

export type Basket = z.output<typeof basket>;

export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw badRequest();
  return result.data;
}
