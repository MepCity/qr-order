import { describe, expect, it } from 'vitest';
import { ORDER_LIMITS, normalizeNote, priceLine } from '../src/index.js';

describe('ORDER_LIMITS', () => {
  it('publishes the agreed limits and cannot be changed at runtime', () => {
    expect(ORDER_LIMITS).toEqual({
      minQuantity: 1,
      maxQuantity: 20,
      minLines: 1,
      maxLines: 40,
      maxNoteCodePoints: 300,
    });
    expect(Object.isFrozen(ORDER_LIMITS)).toBe(true);
  });
});

describe('normalizeNote', () => {
  it('converts CRLF and CR to LF and trims surrounding whitespace', () => {
    expect(normalizeNote('  Az buz\r\nŞekersiz\rSıcak  \n')).toBe('Az buz\nŞekersiz\nSıcak');
  });

  it('composes to NFC so equal-looking notes are byte-identical', () => {
    const decomposed = 'Şekersiz';
    expect(decomposed).not.toBe('Şekersiz');
    expect(normalizeNote(decomposed)).toBe('Şekersiz');
  });

  it('counts code points after composition', () => {
    expect(normalizeNote('ş'.repeat(300))).toBe('ş'.repeat(300));
    expect(normalizeNote('🍰'.repeat(300))).toHaveLength(600);
    expect(() => normalizeNote('a'.repeat(301))).toThrow(RangeError);
    expect(normalizeNote(' '.repeat(50) + 'a'.repeat(300) + ' '.repeat(50))).toHaveLength(300);
  });

  it('rejects NUL and non-text input', () => {
    expect(() => normalizeNote('abc\0')).toThrow(RangeError);
    expect(() => normalizeNote(5 as unknown as string)).toThrow(TypeError);
  });

  it('is idempotent and shared with line pricing', () => {
    const raw = ' Az\r\nbuzlu ';
    expect(normalizeNote(normalizeNote(raw))).toBe(normalizeNote(raw));
    expect(priceLine({ unitPriceCents: 100, quantity: 1, note: raw }).note).toBe(
      normalizeNote(raw),
    );
    expect(() => priceLine({ unitPriceCents: 100, quantity: 1, note: 'a\0' })).toThrow(RangeError);
  });
});
