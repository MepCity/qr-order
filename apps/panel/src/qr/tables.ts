/**
 * ISO/IEC 18004 parameters for Error Correction Level M, Versions 1–10 (byte mode).
 * Max payload at V10-M is 213 UTF-8 bytes, comfortably covering venue QR link URLs.
 */
export interface VersionSpec {
  readonly version: number;
  readonly size: number;
  readonly totalCodewords: number;
  readonly ecPerBlock: number;
  readonly group1Blocks: number;
  readonly group1Data: number;
  readonly group2Blocks: number;
  readonly group2Data: number;
  /** Maximum UTF-8 bytes encodable in Byte mode (8-bit count for V1–9, 16-bit for V10). */
  readonly maxBytes: number;
  readonly alignmentCenters: readonly number[];
}

export const VERSION_SPECS_M: readonly VersionSpec[] = [
  {
    version: 1,
    size: 21,
    totalCodewords: 26,
    ecPerBlock: 10,
    group1Blocks: 1,
    group1Data: 16,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 14,
    alignmentCenters: [],
  },
  {
    version: 2,
    size: 25,
    totalCodewords: 44,
    ecPerBlock: 16,
    group1Blocks: 1,
    group1Data: 28,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 26,
    alignmentCenters: [6, 18],
  },
  {
    version: 3,
    size: 29,
    totalCodewords: 70,
    ecPerBlock: 26,
    group1Blocks: 1,
    group1Data: 44,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 42,
    alignmentCenters: [6, 22],
  },
  {
    version: 4,
    size: 33,
    totalCodewords: 100,
    ecPerBlock: 18,
    group1Blocks: 2,
    group1Data: 32,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 62,
    alignmentCenters: [6, 26],
  },
  {
    version: 5,
    size: 37,
    totalCodewords: 134,
    ecPerBlock: 24,
    group1Blocks: 2,
    group1Data: 43,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 84,
    alignmentCenters: [6, 30],
  },
  {
    version: 6,
    size: 41,
    totalCodewords: 172,
    ecPerBlock: 16,
    group1Blocks: 4,
    group1Data: 27,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 106,
    alignmentCenters: [6, 34],
  },
  {
    version: 7,
    size: 45,
    totalCodewords: 196,
    ecPerBlock: 18,
    group1Blocks: 4,
    group1Data: 31,
    group2Blocks: 0,
    group2Data: 0,
    maxBytes: 122,
    alignmentCenters: [6, 22, 38],
  },
  {
    version: 8,
    size: 49,
    totalCodewords: 242,
    ecPerBlock: 22,
    group1Blocks: 2,
    group1Data: 38,
    group2Blocks: 2,
    group2Data: 39,
    maxBytes: 152,
    alignmentCenters: [6, 24, 42],
  },
  {
    version: 9,
    size: 53,
    totalCodewords: 292,
    ecPerBlock: 22,
    group1Blocks: 3,
    group1Data: 36,
    group2Blocks: 2,
    group2Data: 37,
    maxBytes: 180,
    alignmentCenters: [6, 26, 46],
  },
  {
    version: 10,
    size: 57,
    totalCodewords: 346,
    ecPerBlock: 26,
    group1Blocks: 4,
    group1Data: 43,
    group2Blocks: 1,
    group2Data: 44,
    maxBytes: 213,
    alignmentCenters: [6, 28, 50],
  },
];

export const MAX_QR_BYTES = 213;

/** ISO/IEC 18004 Table C.1: 15-bit BCH format info for EC Level M (00) and masks 0..7. */
export const FORMAT_INFO_M: readonly number[] = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

/** ISO/IEC 18004 Table D.1: 18-bit Golay version info for versions 7..10. */
export const VERSION_INFO: Readonly<Record<number, number>> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

export function totalDataCodewords(spec: VersionSpec): number {
  return spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;
}
