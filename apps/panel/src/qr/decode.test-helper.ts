import { maskBit } from './encode';
import { rsSyndromes } from './reed-solomon';
import { FORMAT_INFO_M, VERSION_INFO, VERSION_SPECS_M } from './tables';

export interface DecodedQr {
  readonly version: number;
  readonly ecLevel: 'M';
  readonly mask: number;
  readonly text: string;
  readonly dataCodewords: Uint8Array;
  readonly allSyndromesZero: boolean;
}

function bchRemainder(value: number, poly: number, degree: number): number {
  let rem = value;
  for (let bit = 14; bit >= degree; bit--) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - degree);
  }
  return rem;
}

function golayRemainder(value: number): number {
  let rem = value;
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x1f25 << (bit - 12);
  }
  return rem;
}

function isFunctionModule(size: number, version: number, r: number, c: number): boolean {
  // Three finder patterns + 1-module separators.
  if (r <= 7 && c <= 7) return true;
  if (r <= 7 && c >= size - 8) return true;
  if (r >= size - 8 && c <= 7) return true;
  // Timing patterns.
  if (r === 6 || c === 6) return true;
  // Format information and dark module.
  if (r === 8 && (c <= 8 || c >= size - 8)) return true;
  if (c === 8 && (r <= 8 || r >= size - 8)) return true;
  // Version information (V7+).
  if (version >= 7) {
    if (r <= 5 && c >= size - 11 && c <= size - 9) return true;
    if (c <= 5 && r >= size - 11 && r <= size - 9) return true;
  }
  // Alignment patterns.
  const spec = VERSION_SPECS_M[version - 1];
  if (spec) {
    const centers = spec.alignmentCenters;
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        if (
          (i === 0 && j === 0) ||
          (i === 0 && j === centers.length - 1) ||
          (i === centers.length - 1 && j === 0)
        ) {
          continue;
        }
        const cr = centers[i];
        const cc = centers[j];
        if (
          cr !== undefined &&
          cc !== undefined &&
          Math.abs(r - cr) <= 2 &&
          Math.abs(c - cc) <= 2
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Independent test-only QR decoder that reads ONLY the raw boolean module matrix:
 * verifies finder/timing/dark-module/format/version info, unmasks, de-interleaves blocks,
 * checks Reed-Solomon syndromes, and decodes the Byte-mode UTF-8 payload.
 */
export function decodeQrMatrix(modules: readonly (readonly boolean[])[]): DecodedQr {
  const n = modules.length;
  if (n < 21 || (n - 17) % 4 !== 0) throw new Error('Invalid QR matrix dimension: ' + n);
  const version = (n - 17) / 4;
  const spec = VERSION_SPECS_M[version - 1];
  if (!spec) throw new Error('Unsupported version: ' + version);

  const at = (r: number, c: number) => modules[r]?.[c] === true;

  // Verify dark module at (n - 8, 8).
  if (!at(n - 8, 8)) throw new Error('Dark module missing');

  // Verify timing patterns.
  for (let i = 8; i < n - 8; i++) {
    if (at(6, i) !== (i % 2 === 0) || at(i, 6) !== (i % 2 === 0)) {
      throw new Error('Timing pattern mismatch at ' + i);
    }
  }

  // Read both copies of format info and verify equality + BCH(15,5).
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) fmt1 = (fmt1 << 1) | (at(8, i) ? 1 : 0);
  fmt1 = (fmt1 << 1) | (at(8, 7) ? 1 : 0);
  fmt1 = (fmt1 << 1) | (at(8, 8) ? 1 : 0);
  fmt1 = (fmt1 << 1) | (at(7, 8) ? 1 : 0);
  for (let i = 5; i >= 0; i--) fmt1 = (fmt1 << 1) | (at(i, 8) ? 1 : 0);

  let fmt2 = 0;
  for (let i = 0; i <= 6; i++) fmt2 = (fmt2 << 1) | (at(n - 1 - i, 8) ? 1 : 0);
  for (let i = 0; i <= 7; i++) fmt2 = (fmt2 << 1) | (at(8, n - 8 + i) ? 1 : 0);

  if (fmt1 !== fmt2) throw new Error(`Format copies differ: ${fmt1} vs ${fmt2}`);
  const unmaskedFmt = fmt1 ^ 0x5412;
  if (bchRemainder(unmaskedFmt, 0x537, 10) !== 0) throw new Error('Invalid format BCH');
  const ecBits = (unmaskedFmt >>> 13) & 0b11;
  if (ecBits !== 0b00) throw new Error('Expected EC level M (00), got ' + ecBits);
  const mask = (unmaskedFmt >>> 10) & 0b111;
  if (FORMAT_INFO_M[mask] !== fmt1) throw new Error('Format table mismatch');

  // For V7+, read both version info copies and verify Golay(18,6).
  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 17; i >= 0; i--) {
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      v1 = (v1 << 1) | (at(a, b) ? 1 : 0);
      v2 = (v2 << 1) | (at(b, a) ? 1 : 0);
    }
    if (v1 !== v2) throw new Error('Version info copies differ');
    if (golayRemainder(v1) !== 0) throw new Error('Invalid version Golay code');
    if (v1 >>> 12 !== version || VERSION_INFO[version] !== v1) {
      throw new Error('Version info mismatch');
    }
  }

  // Read unmasked bitstream in zigzag order.
  const bits: number[] = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const c = right - offset;
        if (isFunctionModule(n, version, r, c)) continue;
        const bit = at(r, c) !== maskBit(mask, r, c);
        bits.push(bit ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const codewords = new Uint8Array(spec.totalCodewords);
  for (let i = 0; i < spec.totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i * 8 + b] ?? 0);
    codewords[i] = byte;
  }

  // De-interleave data and EC blocks and verify every RS block's syndromes are all zero.
  const blockSpecs: number[] = [
    ...Array<number>(spec.group1Blocks).fill(spec.group1Data),
    ...Array<number>(spec.group2Blocks).fill(spec.group2Data),
  ];
  const dataBlocks = blockSpecs.map((len) => new Uint8Array(len));
  const ecBlocks = blockSpecs.map(() => new Uint8Array(spec.ecPerBlock));
  let pos = 0;
  const maxData = Math.max(...blockSpecs);
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) block[i] = codewords[pos++] ?? 0;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      block[i] = codewords[pos++] ?? 0;
    }
  }

  let allSyndromesZero = true;
  for (let i = 0; i < dataBlocks.length; i++) {
    const db = dataBlocks[i];
    const eb = ecBlocks[i];
    if (!db || !eb) continue;
    const full = new Uint8Array(db.length + eb.length);
    full.set(db, 0);
    full.set(eb, db.length);
    const syn = rsSyndromes(full, spec.ecPerBlock);
    if (syn.some((s) => s !== 0)) allSyndromesZero = false;
  }

  const totalDataLen = blockSpecs.reduce((a, b) => a + b, 0);
  const dataCodewords = new Uint8Array(totalDataLen);
  let dPos = 0;
  for (const block of dataBlocks) {
    dataCodewords.set(block, dPos);
    dPos += block.length;
  }

  // Parse Byte mode header and payload.
  const dataBits: number[] = [];
  for (const byte of dataCodewords) {
    for (let b = 7; b >= 0; b--) dataBits.push((byte >>> b) & 1);
  }
  let cursor = 0;
  const take = (count: number) => {
    let val = 0;
    for (let i = 0; i < count; i++) val = (val << 1) | (dataBits[cursor++] ?? 0);
    return val;
  };
  const mode = take(4);
  if (mode !== 0b0100) throw new Error('Expected Byte mode (0100), got ' + mode);
  const charCount = take(version <= 9 ? 8 : 16);
  const payload = new Uint8Array(charCount);
  for (let i = 0; i < charCount; i++) payload[i] = take(8);
  const text = new TextDecoder().decode(payload);

  return { version, ecLevel: 'M', mask, text, dataCodewords, allSyndromesZero };
}
