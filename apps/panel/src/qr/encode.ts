import { buildInterleavedCodewords, encodeByteDataCodewords } from './codewords';
import {
  applyMask,
  createGrid,
  drawFunctionPatterns,
  maskBit,
  penaltyScore,
  placeCodewords,
} from './matrix';
import { MAX_QR_BYTES, VERSION_SPECS_M } from './tables';

export { buildInterleavedCodewords, encodeByteDataCodewords, maskBit, penaltyScore };

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly mask: number;
  /** Row-major boolean grid: true = dark module, false = light module. */
  readonly modules: readonly (readonly boolean[])[];
}

/** Thrown when a payload does not fit the largest supported version (V10-M, Byte mode). */
export class QrCapacityError extends RangeError {
  constructor(
    readonly byteLength: number,
    readonly maxBytes: number = MAX_QR_BYTES,
  ) {
    super(`QR payload of ${byteLength} bytes exceeds ${maxBytes} bytes`);
    this.name = 'QrCapacityError';
  }
}

/** Encodes a UTF-8 string into an ISO/IEC 18004 QR matrix (Byte mode, Level M, Versions 1–10). */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS_M.find((entry) => bytes.length <= entry.maxBytes);
  if (bytes.length > MAX_QR_BYTES || !spec) throw new QrCapacityError(bytes.length);

  const data = encodeByteDataCodewords(bytes, spec);
  const codewords = buildInterleavedCodewords(data, spec);

  const grid = createGrid(spec.size);
  drawFunctionPatterns(grid, spec);
  placeCodewords(grid, codewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(grid, mask);
    const score = penaltyScore(grid.dark);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
    // XORing the same mask restores the unmasked data modules.
    applyMask(grid, mask);
  }
  applyMask(grid, bestMask);

  return {
    version: spec.version,
    size: spec.size,
    mask: bestMask,
    modules: grid.dark.map((row) => [...row]),
  };
}
