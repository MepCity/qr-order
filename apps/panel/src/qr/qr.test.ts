import { describe, expect, it } from 'vitest';
import { decodeQrMatrix } from './decode.test-helper';
import { encodeByteDataCodewords, encodeQrMatrix, penaltyScore } from './encode';
import { rsRemainder, rsSyndromes } from './reed-solomon';
import { qrToSvgPath } from './svg';
import { FORMAT_INFO_M, MAX_QR_BYTES, VERSION_INFO, VERSION_SPECS_M } from './tables';

const toAscii = (modules: readonly (readonly boolean[])[]) =>
  modules.map((row) => row.map((cell) => (cell ? '#' : '.')).join(''));

describe('Reed-Solomon GF(256) against ISO/IEC 18004 and Thonky published vectors', () => {
  it('matches ISO/IEC 18004 Annex I ("01234567" V1-M) EC codewords byte-for-byte', () => {
    const data = new Uint8Array([
      16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17,
    ]);
    const ec = rsRemainder(data, 10);
    expect([...ec]).toEqual([165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
    expect([...rsSyndromes(new Uint8Array([...data, ...ec]), 10)]).toEqual(Array(10).fill(0));
  });

  it('matches Thonky published V1-M ("HELLO WORLD") EC codewords byte-for-byte', () => {
    const data = new Uint8Array([
      32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17,
    ]);
    const ec = rsRemainder(data, 10);
    expect([...ec]).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
    expect([...rsSyndromes(new Uint8Array([...data, ...ec]), 10)]).toEqual(Array(10).fill(0));
  });

  it('matches Thonky published V1-Q ("HELLO WORLD") EC codewords byte-for-byte', () => {
    const data = new Uint8Array([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236]);
    const ec = rsRemainder(data, 13);
    expect([...ec]).toEqual([168, 72, 22, 82, 217, 54, 156, 0, 46, 15, 180, 122, 16]);
    expect([...rsSyndromes(new Uint8Array([...data, ...ec]), 13)]).toEqual(Array(13).fill(0));
  });

  it('matches ISO/IEC 18004 Byte mode data codewords for "Hello, world!" (V1-M)', () => {
    const spec = VERSION_SPECS_M[0]!;
    const bytes = new TextEncoder().encode('Hello, world!');
    expect([...encodeByteDataCodewords(bytes, spec)]).toEqual([
      0x40, 0xd4, 0x86, 0x56, 0xc6, 0xc6, 0xf2, 0xc2, 0x07, 0x76, 0xf7, 0x26, 0xc6, 0x42, 0x10,
      0xec,
    ]);
  });
});

describe('format and version information tables', () => {
  it('matches ISO/IEC 18004 Table C.1 (BCH 15,5) and Table D.1 (Golay 18,6)', () => {
    for (let mask = 0; mask < 8; mask++) {
      let rem = mask << 10;
      for (let bit = 14; bit >= 10; bit--) {
        if ((rem >>> bit) & 1) rem ^= 0x537 << (bit - 10);
      }
      expect(((mask << 10) | rem) ^ 0x5412).toBe(FORMAT_INFO_M[mask]);
    }
    for (const version of [7, 8, 9, 10]) {
      let rem = version << 12;
      for (let bit = 17; bit >= 12; bit--) {
        if ((rem >>> bit) & 1) rem ^= 0x1f25 << (bit - 12);
      }
      expect((version << 12) | rem).toBe(VERSION_INFO[version]);
    }
  });
});

describe('structural invariants and reference vectors (V1, V2, V7)', () => {
  const vectors = [
    {
      name: 'V1-M "Hello, world!"',
      input: 'Hello, world!',
      version: 1,
      size: 21,
      alignment: [] as readonly [number, number][],
    },
    {
      name: 'V2-M "https://example.com/q/1"',
      input: 'https://example.com/q/1',
      version: 2,
      size: 25,
      alignment: [[18, 18]] as readonly [number, number][],
    },
    {
      name: 'V7-M 110-byte URL with version info',
      input: 'https://example.com/q/' + 'AbCdEfGhIjKlMnOpQrStUv'.repeat(4),
      version: 7,
      size: 45,
      alignment: [
        [6, 22],
        [22, 6],
        [22, 22],
        [22, 38],
        [38, 22],
        [38, 38],
      ] as readonly [number, number][],
    },
  ] as const;

  for (const vec of vectors) {
    it(`verifies finder, alignment, timing, format, version, and RS integrity for ${vec.name}`, () => {
      const qr = encodeQrMatrix(vec.input);
      expect(qr.version).toBe(vec.version);
      expect(qr.size).toBe(vec.size);
      expect(penaltyScore(qr.modules)).toBeGreaterThan(0);

      // Verify all three 7x7 finder patterns.
      const ascii = toAscii(qr.modules);
      const finder = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
      for (const [top, left] of [
        [0, 0],
        [0, vec.size - 7],
        [vec.size - 7, 0],
      ] as const) {
        for (let r = 0; r < 7; r++) {
          expect(ascii[top + r]!.slice(left, left + 7)).toBe(finder[r]);
        }
      }

      // Verify alignment patterns.
      const align = ['#####', '#...#', '#.#.#', '#...#', '#####'];
      for (const [cr, cc] of vec.alignment) {
        for (let dr = -2; dr <= 2; dr++) {
          expect(ascii[cr + dr]!.slice(cc - 2, cc + 3)).toBe(align[dr + 2]);
        }
      }

      // Independent matrix decoder verifies format BCH, version Golay, RS syndromes, and payload.
      const decoded = decodeQrMatrix(qr.modules);
      expect(decoded.version).toBe(vec.version);
      expect(decoded.ecLevel).toBe('M');
      expect(decoded.mask).toBe(qr.mask);
      expect(decoded.allSyndromesZero).toBe(true);
      expect(decoded.text).toBe(vec.input);
    });
  }
});

describe('round-trip decoding across versions 1–10 and random inputs', () => {
  it('round-trips every version boundary from V1 through V10 with zero RS syndromes', () => {
    const samples = [
      '',
      'a',
      'Hello, world!',
      'https://example.com/q/AbCdEfGhIjKlMnOpQrStUv',
      'http://127.0.0.1:3181/q/0123456789abcdefghijkl',
      'Türkçe menü · Masa 12 · Çay & Kahve',
      'x'.repeat(14),
      'x'.repeat(15),
      'x'.repeat(26),
      'x'.repeat(42),
      'x'.repeat(62),
      'x'.repeat(84),
      'x'.repeat(106),
      'x'.repeat(122),
      'x'.repeat(152),
      'x'.repeat(180),
      'x'.repeat(213),
    ];
    for (const text of samples) {
      const qr = encodeQrMatrix(text);
      const decoded = decodeQrMatrix(qr.modules);
      expect(decoded.version).toBe(qr.version);
      expect(decoded.mask).toBe(qr.mask);
      expect(decoded.allSyndromesZero).toBe(true);
      expect(decoded.text).toBe(text);
    }
  });

  it('round-trips deterministic pseudo-random payloads across all 10 versions', () => {
    let seed = 0x5eed1234;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    };
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_/:.?=&';
    const seenVersions = new Set<number>();

    for (let i = 0; i < 40; i++) {
      const len = 1 + ((i * 19 + nextByte()) % MAX_QR_BYTES);
      let text = '';
      for (let j = 0; j < len; j++) {
        text += alphabet[nextByte() % alphabet.length];
      }
      const qr = encodeQrMatrix(text);
      seenVersions.add(qr.version);
      const decoded = decodeQrMatrix(qr.modules);
      expect(decoded.text).toBe(text);
      expect(decoded.allSyndromesZero).toBe(true);
    }
    expect(seenVersions.size).toBe(10);
  });

  it('rejects payloads longer than MAX_QR_BYTES and renders valid SVG paths', () => {
    expect(() => encodeQrMatrix('a'.repeat(MAX_QR_BYTES + 1))).toThrow(RangeError);
    const qr = encodeQrMatrix('https://example.com/q/AbCdEfGhIjKlMnOpQrStUv');
    const svg = qrToSvgPath(qr, 4);
    expect(svg.size).toBe(qr.size + 8);
    expect(svg.path).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
  });
});
