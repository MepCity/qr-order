import { rsRemainder } from './reed-solomon';
import { totalDataCodewords, type VersionSpec } from './tables';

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
