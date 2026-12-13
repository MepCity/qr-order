import { CURRENCIES } from './catalog.js';
import { OPTION_LIMITS, ORDER_LIMITS } from './limits.js';
import { PAYMENT_METHODS } from './payment.js';

/** Longest product id PRODUCT_ID_PATTERN admits; the API schema uses it as its bound. */
export const PRODUCT_ID_MAX_LENGTH = 100;
/** Longest option group or choice id OPTION_ID_PATTERN admits. */
export const OPTION_ID_MAX_LENGTH = 64;

/** Bytes of `text` encoded as UTF-8 (a lone surrogate counts as U+FFFD, 3 bytes). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

const longest = (values: readonly string[]) =>
  values.reduce((best, value) => (value.length > best.length ? value : best), '');

/**
 * The largest order request (POST /orders body) the API schema accepts, written compactly as
 * JSON.stringify writes it: every count and length at its limit, and every note character one
 * that JSON escapes as \u00XX (6 bytes, the most JSON.stringify spends on one code point).
 */
export function largestOrderBody() {
  const note = '\u0001'.repeat(ORDER_LIMITS.maxNoteCodePoints);
  const id = (prefix: string, index: number, length: number) =>
    (prefix + index).padEnd(length, 'x');
  const { maxGroupsPerProduct, maxSelectionsPerLine } = OPTION_LIMITS;
  const perGroup = maxSelectionsPerLine / maxGroupsPerProduct;
  const selections = Array.from({ length: maxGroupsPerProduct }, (_, group) => ({
    groupId: id('g', group, OPTION_ID_MAX_LENGTH),
    choiceIds: Array.from({ length: perGroup }, (_, choice) =>
      id('c', choice, OPTION_ID_MAX_LENGTH),
    ),
  }));
  return {
    payment: longest(PAYMENT_METHODS),
    policyVersion: 'f'.repeat(32),
    currency: longest(CURRENCIES),
    note,
    items: Array.from({ length: ORDER_LIMITS.maxLines }, (_, line) => ({
      productId: id('p', line, PRODUCT_ID_MAX_LENGTH),
      expectedUnitMinor: Number.MAX_SAFE_INTEGER,
      quantity: ORDER_LIMITS.maxQuantity,
      note,
      selections,
    })),
  };
}

/**
 * Body size limit of the guest API in bytes, derived from the schema limits: the largest compact
 * request plus a quarter for other encoders (escaped non-ASCII, whitespace), rounded up to whole
 * KiB. Every proxy in front of the API must allow at least this much; the storefront checks the
 * real UTF-8 size of a request against it before sending.
 */
export const ORDER_BODY_LIMIT_BYTES =
  Math.ceil((utf8Length(JSON.stringify(largestOrderBody())) * 1.25) / 1024) * 1024;
