import { CURRENCIES } from './catalog.js';
import { NOTE_RAW_MAX_LENGTH, OPTION_LIMITS, ORDER_LIMITS } from './limits.js';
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
 * The longest note the schema accepts that is still valid after normalisation: the code point
 * limit in control characters (JSON escapes each as \u00XX, 6 bytes, the most JSON.stringify
 * spends on one code point), padded to NOTE_RAW_MAX_LENGTH with ideographic spaces (U+3000), which
 * normalisation trims and an ASCII-only encoder escapes as 6 bytes each.
 */
export function largestNote(): string {
  const kept = ORDER_LIMITS.maxNoteCodePoints;
  return '\u0001'.repeat(kept) + '\u3000'.repeat(NOTE_RAW_MAX_LENGTH - kept);
}

/**
 * The largest order request (POST /orders body) the API schema accepts: every count and length
 * at its limit, every note as long as the schema reads (largestNote).
 */
export function largestOrderBody() {
  const note = largestNote();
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
 * `value` as JSON written the most expensive way a standard encoder writes it: indented by four
 * spaces, and every UTF-16 unit outside ASCII escaped as \uXXXX (6 bytes; no encoder spends more
 * on a string unit: raw UTF-8 takes at most 3 bytes per unit, short escapes 2).
 */
export function worstCaseJson(value: unknown): string {
  return JSON.stringify(value, null, 4).replace(
    /[\u0080-\uffff]/g,
    (unit) => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * Body size limit of the guest API in bytes: the largest valid request written the most
 * expensive way (worstCaseJson of largestOrderBody), rounded up to whole KiB. Every valid order is
 * read whatever its encoder, and nothing larger is. The API's body parser and the storefront's
 * proxy both refuse a larger body with 413; the storefront also checks the real UTF-8 size of a
 * request against it before sending.
 */
export const ORDER_BODY_LIMIT_BYTES =
  Math.ceil(utf8Length(worstCaseJson(largestOrderBody())) / 1024) * 1024;
