import { describe, expect, it } from 'vitest';
import {
  NOTE_RAW_MAX_LENGTH,
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  ORDER_BODY_LIMIT_BYTES,
  ORDER_LIMITS,
  PRODUCT_ID_PATTERN,
  largestNote,
  largestOrderBody,
  normalizeNote,
  utf8Length,
  worstCaseJson,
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
    // As long as the schema reads, and still valid once normalised.
    expect(body.note).toHaveLength(NOTE_RAW_MAX_LENGTH);
    expect([...normalizeNote(body.note)]).toHaveLength(ORDER_LIMITS.maxNoteCodePoints);
    // Every unit costs an ASCII-only encoder its maximum, 6 bytes.
    expect(worstCaseJson(body.note)).toHaveLength(2 + 6 * NOTE_RAW_MAX_LENGTH);
  });

  it('is the worst case: no other note of the accepted length costs more', () => {
    const rivals = [
      // Kept code points that JSON.stringify escapes, or that take four UTF-8 bytes.
      '\u0001'.repeat(NOTE_RAW_MAX_LENGTH),
      '😀'.repeat(NOTE_RAW_MAX_LENGTH / 2),
      // Decomposed Hangul (three units compose into one syllable) and a lone surrogate.
      '\u1100\u1161\u11a8'.repeat(NOTE_RAW_MAX_LENGTH / 3),
      '\ud800'.repeat(NOTE_RAW_MAX_LENGTH),
      '\r\n'.repeat(NOTE_RAW_MAX_LENGTH / 2),
    ];
    const worst = utf8Length(worstCaseJson(largestNote()));
    for (const note of rivals) {
      expect(note).toHaveLength(NOTE_RAW_MAX_LENGTH);
      expect(utf8Length(JSON.stringify(note))).toBeLessThanOrEqual(worst);
      expect(utf8Length(worstCaseJson(note))).toBeLessThanOrEqual(worst);
    }
  });
});

describe('ORDER_BODY_LIMIT_BYTES', () => {
  const body = largestOrderBody();

  it('reads the largest valid body however it is encoded, rounded up to whole KiB', () => {
    const compact = utf8Length(JSON.stringify(body));
    const worst = utf8Length(worstCaseJson(body));
    // The audit's 94,604-byte basket exceeded the former 64 KiB limit.
    expect(compact).toBeGreaterThan(94_604);
    for (const text of [
      JSON.stringify(body),
      JSON.stringify(body, null, 2),
      JSON.stringify(body, null, '\t'),
      worstCaseJson(body),
    ])
      expect(utf8Length(text)).toBeLessThanOrEqual(ORDER_BODY_LIMIT_BYTES);
    expect(ORDER_BODY_LIMIT_BYTES - worst).toBeLessThan(1024);
    expect(ORDER_BODY_LIMIT_BYTES % 1024).toBe(0);
    // A bound, not an invitation: well under a megabyte.
    expect(ORDER_BODY_LIMIT_BYTES).toBeLessThan(512 * 1024);
  });
});
