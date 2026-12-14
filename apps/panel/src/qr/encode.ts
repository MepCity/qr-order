import { rsRemainder } from './reed-solomon';
import {
  FORMAT_INFO_M,
  MAX_QR_BYTES,
  VERSION_INFO,
  VERSION_SPECS_M,
  totalDataCodewords,
  type VersionSpec,
} from './tables';

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly mask: number;
  /** Row-major boolean grid: true = dark module, false = light module. */
  readonly modules: readonly (readonly boolean[])[];
}

function appendBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1);
  }
}

/** Encodes UTF-8 bytes into Byte mode data codewords for the given VersionSpec. */
export function encodeByteDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCapacity = totalDataCodewords(spec);
  const capacityBits = dataCapacity * 8;
  const bits: number[] = [];
  // Byte mode indicator: 0100.
  appendBits(bits, 0b0100, 4);
  // Character count indicator: 8 bits for versions 1–9, 16 bits for version 10.
  appendBits(bits, bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) appendBits(bits, b, 8);
  // Up to 4 zero terminator bits, clipped to capacity.
  const terminator = Math.min(4, capacityBits - bits.length);
  appendBits(bits, 0, terminator);
  // Pad to next byte boundary.
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(dataCapacity);
  const byteLen = bits.length / 8;
  for (let i = 0; i < byteLen; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | (bits[i * 8 + b] ?? 0);
    out[i] = val;
  }
  const padBytes = [0xec, 0x11];
  for (let i = byteLen; i < dataCapacity; i++) {
    out[i] = padBytes[(i - byteLen) % 2] ?? 0xec;
  }
  return out;
}

/** Splits data into RS blocks, computes EC bytes per block, and interleaves data then EC. */
export function buildInterleavedCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i++) {
    const block = data.slice(offset, offset + spec.group1Data);
    offset += spec.group1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i++) {
    const block = data.slice(offset, offset + spec.group2Data);
    offset += spec.group2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }

  const out = new Uint8Array(spec.totalCodewords);
  let pos = 0;
  const maxDataLen = Math.max(spec.group1Data, spec.group2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[pos++] = block[i] ?? 0;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      out[pos++] = block[i] ?? 0;
    }
  }
  return out;
}

interface Grid {
  readonly size: number;
  readonly dark: boolean[][];
  readonly func: boolean[][];
}

function createGrid(size: number): Grid {
  return {
    size,
    dark: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
    func: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
  };
}

function setFunc(grid: Grid, r: number, c: number, isDark: boolean): void {
  const rowDark = grid.dark[r];
  const rowFunc = grid.func[r];
  if (rowDark && rowFunc) {
    rowDark[c] = isDark;
    rowFunc[c] = true;
  }
}

function drawFinder(grid: Grid, top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= grid.size || c < 0 || c >= grid.size) continue;
      const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
      const isDark = dist === 0 || dist === 1 || dist === 3;
      setFunc(grid, r, c, isDark);
    }
  }
}

function drawAlignment(grid: Grid, centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(grid, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

function drawFunctionPatterns(grid: Grid, spec: VersionSpec): void {
  const n = grid.size;
  drawFinder(grid, 0, 0);
  drawFinder(grid, 0, n - 7);
  drawFinder(grid, n - 7, 0);

  for (let i = 8; i < n - 8; i++) {
    setFunc(grid, 6, i, i % 2 === 0);
    setFunc(grid, i, 6, i % 2 === 0);
  }

  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const isTopLeft = i === 0 && j === 0;
      const isTopRight = i === 0 && j === centers.length - 1;
      const isBottomLeft = i === centers.length - 1 && j === 0;
      if (isTopLeft || isTopRight || isBottomLeft) continue;
      const r = centers[i];
      const c = centers[j];
      if (r !== undefined && c !== undefined) drawAlignment(grid, r, c);
    }
  }

  // Dark module and format information reservation.
  setFunc(grid, n - 8, 8, true);
  drawFormatBits(grid, 0);
  if (spec.version >= 7) drawVersionBits(grid, spec.version);
}

function drawFormatBits(grid: Grid, mask: number): void {
  const n = grid.size;
  const bits = FORMAT_INFO_M[mask] ?? 0;
  // Copy 1 around top-left finder: bit 14 at (8,0) down to bit 0 at (0,8).
  for (let i = 0; i <= 5; i++) setFunc(grid, 8, i, ((bits >>> (14 - i)) & 1) === 1);
  setFunc(grid, 8, 7, ((bits >>> 8) & 1) === 1);
  setFunc(grid, 8, 8, ((bits >>> 7) & 1) === 1);
  setFunc(grid, 7, 8, ((bits >>> 6) & 1) === 1);
  for (let i = 0; i <= 5; i++) setFunc(grid, 5 - i, 8, ((bits >>> (5 - i)) & 1) === 1);

  // Copy 2: bits 14..8 along bottom-left (N-1..N-7, 8), bits 7..0 along top-right (8, N-8..N-1).
  for (let i = 0; i <= 6; i++) setFunc(grid, n - 1 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
  for (let i = 0; i <= 7; i++) setFunc(grid, 8, n - 8 + i, ((bits >>> (7 - i)) & 1) === 1);
}

function drawVersionBits(grid: Grid, version: number): void {
  const n = grid.size;
  const bits = VERSION_INFO[version];
  if (bits === undefined) return;
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = n - 11 + (i % 3);
    setFunc(grid, a, b, bit);
    setFunc(grid, b, a, bit);
  }
}

function placeCodewords(grid: Grid, codewords: Uint8Array): void {
  const n = grid.size;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const c = right - offset;
        if (grid.func[r]?.[c]) continue;
        let isDark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3] ?? 0;
          isDark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        const row = grid.dark[r];
        if (row) row[c] = isDark;
      }
    }
    upward = !upward;
  }
}

export function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(grid: Grid, mask: number): void {
  for (let r = 0; r < grid.size; r++) {
    const rowDark = grid.dark[r];
    const rowFunc = grid.func[r];
    if (!rowDark || !rowFunc) continue;
    for (let c = 0; c < grid.size; c++) {
      if (!rowFunc[c] && maskBit(mask, r, c)) {
        rowDark[c] = !rowDark[c];
      }
    }
  }
  drawFormatBits(grid, mask);
}

/** ISO/IEC 18004 Section 7.8.3.1 penalty score across all four rules (N1–N4). */
export function penaltyScore(dark: readonly (readonly boolean[])[]): number {
  const n = dark.length;
  let score = 0;

  // N1 (runs >= 5) and N3 (finder-like 1:1:3:1:1 with 4 light modules on either side).
  const checkLine = (get: (i: number) => boolean) => {
    let runColor = get(0);
    let runLen = 1;
    for (let i = 1; i < n; i++) {
      const color = get(i);
      if (color === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);

    for (let i = 0; i <= n - 11; i++) {
      const p1 =
        get(i) &&
        !get(i + 1) &&
        get(i + 2) &&
        get(i + 3) &&
        get(i + 4) &&
        !get(i + 5) &&
        get(i + 6) &&
        !get(i + 7) &&
        !get(i + 8) &&
        !get(i + 9) &&
        !get(i + 10);
      const p2 =
        !get(i) &&
        !get(i + 1) &&
        !get(i + 2) &&
        !get(i + 3) &&
        get(i + 4) &&
        !get(i + 5) &&
        get(i + 6) &&
        get(i + 7) &&
        get(i + 8) &&
        !get(i + 9) &&
        get(i + 10);
      if (p1 || p2) score += 40;
    }
  };

  for (let r = 0; r < n; r++) checkLine((c) => dark[r]?.[c] === true);
  for (let c = 0; c < n; c++) checkLine((r) => dark[r]?.[c] === true);

  // N2: 2x2 same-color blocks.
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = dark[r]?.[c] === true;
      if (
        (dark[r]?.[c + 1] === true) === v &&
        (dark[r + 1]?.[c] === true) === v &&
        (dark[r + 1]?.[c + 1] === true) === v
      ) {
        score += 3;
      }
    }
  }

  // N4: dark module balance around 50% in 5% steps (integer math).
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (dark[r]?.[c]) darkCount++;
    }
  }
  const total = n * n;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  score += k * 10;
  return score;
}

/** Encodes a UTF-8 string into an ISO/IEC 18004 QR matrix (Byte mode, Level M, Versions 1–10). */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_QR_BYTES) {
    throw new RangeError(`QR payload exceeds ${MAX_QR_BYTES} bytes`);
  }
  const spec = VERSION_SPECS_M.find((entry) => bytes.length <= entry.maxBytes);
  if (!spec) throw new RangeError('No QR version available for payload');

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
