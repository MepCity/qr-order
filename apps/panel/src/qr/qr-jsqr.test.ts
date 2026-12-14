import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { QrCapacityError, encodeQrMatrix, type QrMatrix } from './encode';

/*
 * Independent check of the encoder: the matrix is rasterised here (not through the project's SVG
 * renderer or its test decoder) and read back by jsQR, a third-party decoder that locates the
 * symbol in pixels, so finder/timing/format/version/RS/masking mistakes all surface as failures.
 */

const QUIET_ZONE = 4;
const SCALE = 4;

/** Byte-mode capacities for error correction level M (ISO/IEC 18004:2015, Table 7). */
const ISO_BYTE_CAPACITY_M = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213] as const;

function rasterise(matrix: QrMatrix): { data: Uint8ClampedArray; side: number } {
  const side = (matrix.size + QUIET_ZONE * 2) * SCALE;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (!matrix.modules[r]?.[c]) continue;
      for (let dy = 0; dy < SCALE; dy++) {
        const y = (r + QUIET_ZONE) * SCALE + dy;
        for (let dx = 0; dx < SCALE; dx++) {
          const offset = (y * side + (c + QUIET_ZONE) * SCALE + dx) * 4;
          data[offset] = 0;
          data[offset + 1] = 0;
          data[offset + 2] = 0;
        }
      }
    }
  }
  return { data, side };
}

function readBack(text: string): { version: number; decoded: string; bytes: number[] } {
  const matrix = encodeQrMatrix(text);
  const { data, side } = rasterise(matrix);
  const result = jsQR(data, side, side, { inversionAttempts: 'dontInvert' });
  if (!result) throw new Error(`jsQR found no symbol (version ${matrix.version})`);
  expect(result.version).toBe(matrix.version);
  return { version: matrix.version, decoded: result.data, bytes: result.binaryData };
}

function expectExact(text: string): number {
  const { version, decoded, bytes } = readBack(text);
  expect(decoded).toBe(text);
  expect(bytes).toEqual([...new TextEncoder().encode(text)]);
  return version;
}

describe('QR encoder read back by jsQR', () => {
  it('decodes every version 1–10 exactly at and just past its byte capacity', () => {
    ISO_BYTE_CAPACITY_M.forEach((capacity, index) => {
      expect(expectExact('q'.repeat(capacity))).toBe(index + 1);
      if (index + 1 < ISO_BYTE_CAPACITY_M.length) {
        expect(expectExact('q'.repeat(capacity + 1))).toBe(index + 2);
      }
    });
  });

  it('decodes a realistic storefront link', () => {
    expectExact('https://menu.example.com.tr/q/Zx3_kP9-aQ2mT7vB4nL8cR1d');
  });

  it('decodes UTF-8 multi-byte text exactly', () => {
    for (const text of [
      'Türkçe menü · Masa 12 · Çay & Kahve',
      'İğüşöç ĞÜŞÖÇ ı',
      'Кафе ☕ 東京 🍰',
      '€ 12,50 — oda 204',
    ]) {
      expectExact(text);
    }
  });

  it('decodes 240 seeded pseudo-random payloads across all versions', () => {
    let seed = 0x9e3779b9;
    const next = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&()*+,;=% çğış';
    const versions = new Set<number>();
    for (let i = 0; i < 240; i++) {
      let text = '';
      const target = 1 + (next() % 213);
      while (new TextEncoder().encode(text).length < target) {
        const candidate = text + alphabet[next() % alphabet.length];
        if (new TextEncoder().encode(candidate).length > 213) break;
        text = candidate;
      }
      versions.add(expectExact(text));
    }
    expect(versions.size).toBe(10);
  });

  it('refuses over-capacity input with a typed error', () => {
    const tooLong = 'q'.repeat(214);
    expect(() => encodeQrMatrix(tooLong)).toThrow(QrCapacityError);
    try {
      encodeQrMatrix('ç'.repeat(107));
      expect.unreachable('a 214-byte UTF-8 payload must not encode');
    } catch (error) {
      expect(error).toBeInstanceOf(QrCapacityError);
      expect(error).toMatchObject({ byteLength: 214, maxBytes: 213 });
    }
  });
});
