import { describe, expect, it } from 'vitest';
import {
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  ORDER_BODY_LIMIT_BYTES,
  ORDER_LIMITS,
  PRODUCT_ID_PATTERN,
  largestOrderBody,
  normalizeNote,
  utf8Length,
} from '../src/index.js';

describe('utf8Length', () => {
  it('counts UTF-8 bytes per code point', () => {
    for (const text of ['', 'abc', 'çay', '₺230', '😀', 'a\u0001b', 'İçecekler birlikte gelsin.'])
      expect(utf8Length(text)).toBe(Buffer.byteLength(text, 'utf8'));
    // A lone surrogate is sent as U+FFFD by every UTF-8 encoder.
    expect(utf8Length('\ud800')).toBe(Buffer.byteLength('\ud800', 'utf8'));
  });
});

describe('largestOrderBody', () => {
  const body = largestOrderBody();

  it('reaches every count and length limit with valid ids and notes', () => {
    expect(body.items).toHaveLength(ORDER_LIMITS.maxLines);
    const [line] = body.items;
    expect(line?.quantity).toBe(ORDER_LIMITS.maxQuantity);
    expect(line?.productId).toMatch(PRODUCT_ID_PATTERN);
    expect(line?.productId).toHaveLength(100);
    expect(line?.selections).toHaveLength(OPTION_LIMITS.maxGroupsPerProduct);
    expect(line?.selections.flatMap((s) => s.choiceIds)).toHaveLength(
      OPTION_LIMITS.maxSelectionsPerLine,
    );
    for (const s of line?.selections ?? []) {
      expect(s.groupId).toMatch(OPTION_ID_PATTERN);
      expect(s.groupId).toHaveLength(64);
      for (const c of s.choiceIds) expect(c).toMatch(OPTION_ID_PATTERN);
    }
    expect(normalizeNote(body.note)).toBe(body.note);
    expect([...body.note]).toHaveLength(ORDER_LIMITS.maxNoteCodePoints);
    // Every note character costs JSON.stringify its maximum, 6 bytes.
    expect(JSON.stringify(body.note)).toHaveLength(2 + 6 * ORDER_LIMITS.maxNoteCodePoints);
  });

  it('fits the body limit with a margin of at least a fifth', () => {
    const size = utf8Length(JSON.stringify(body));
    // The audit's 94,604-byte basket exceeded the former 64 KiB limit.
    expect(size).toBeGreaterThan(94_604);
    expect(ORDER_BODY_LIMIT_BYTES).toBeGreaterThanOrEqual(size * 1.2);
    expect(ORDER_BODY_LIMIT_BYTES % 1024).toBe(0);
    // A bound, not an invitation: well under a megabyte.
    expect(ORDER_BODY_LIMIT_BYTES).toBeLessThan(512 * 1024);
  });
});
