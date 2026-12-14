import { FORMAT_INFO_M, VERSION_INFO, type VersionSpec } from './tables';

export interface QrGrid {
  readonly size: number;
  readonly dark: boolean[][];
  readonly func: boolean[][];
}

export function createGrid(size: number): QrGrid {
  return {
    size,
    dark: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
    func: Array.from({ length: size }, () => Array<boolean>(size).fill(false)),
  };
}

function setFunc(grid: QrGrid, r: number, c: number, isDark: boolean): void {
  const rowDark = grid.dark[r];
  const rowFunc = grid.func[r];
  if (rowDark && rowFunc) {
    rowDark[c] = isDark;
    rowFunc[c] = true;
  }
}

function drawFinder(grid: QrGrid, top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= grid.size || c < 0 || c >= grid.size) continue;
      const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
      setFunc(grid, r, c, dist === 0 || dist === 1 || dist === 3);
    }
  }
}

function drawAlignment(grid: QrGrid, centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(grid, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

export function drawFormatBits(grid: QrGrid, mask: number): void {
  const n = grid.size;
  const bits = FORMAT_INFO_M[mask] ?? 0;
  for (let i = 0; i <= 5; i++) setFunc(grid, 8, i, ((bits >>> (14 - i)) & 1) === 1);
  setFunc(grid, 8, 7, ((bits >>> 8) & 1) === 1);
  setFunc(grid, 8, 8, ((bits >>> 7) & 1) === 1);
  setFunc(grid, 7, 8, ((bits >>> 6) & 1) === 1);
  for (let i = 0; i <= 5; i++) setFunc(grid, 5 - i, 8, ((bits >>> (5 - i)) & 1) === 1);
  for (let i = 0; i <= 6; i++) setFunc(grid, n - 1 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
  for (let i = 0; i <= 7; i++) setFunc(grid, 8, n - 8 + i, ((bits >>> (7 - i)) & 1) === 1);
}

function drawVersionBits(grid: QrGrid, version: number): void {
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

export function drawFunctionPatterns(grid: QrGrid, spec: VersionSpec): void {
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
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (isCorner) continue;
      const r = centers[i];
      const c = centers[j];
      if (r !== undefined && c !== undefined) drawAlignment(grid, r, c);
    }
  }

  setFunc(grid, n - 8, 8, true);
  drawFormatBits(grid, 0);
  if (spec.version >= 7) drawVersionBits(grid, spec.version);
}

export function placeCodewords(grid: QrGrid, codewords: Uint8Array): void {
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

export function applyMask(grid: QrGrid, mask: number): void {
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

function linePenalty(n: number, get: (i: number) => boolean): number {
  let score = 0;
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
  return score;
}

/** ISO/IEC 18004 Section 7.8.3.1 penalty score across all four rules (N1–N4). */
export function penaltyScore(dark: readonly (readonly boolean[])[]): number {
  const n = dark.length;
  let score = 0;
  for (let r = 0; r < n; r++) score += linePenalty(n, (c) => dark[r]?.[c] === true);
  for (let c = 0; c < n; c++) score += linePenalty(n, (r) => dark[r]?.[c] === true);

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

  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (dark[r]?.[c]) darkCount++;
    }
  }
  const total = n * n;
  score += Math.floor(Math.abs(darkCount * 20 - total * 10) / total) * 10;
  return score;
}
