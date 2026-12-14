/**
 * Galois Field GF(256) arithmetic (primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 = 0x11D) and
 * Reed-Solomon error-correction codeword generation per ISO/IEC 18004 Section 7.5.2.
 */

const GF_PRIM = 0x11d;
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = value;
    LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= GF_PRIM;
  }
  for (let i = 255; i < 512; i++) {
    EXP[i] = EXP[i - 255] ?? 0;
  }
}

export function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[(LOG[a] ?? 0) + (LOG[b] ?? 0)] ?? 0;
}

export function gfPow(exponent: number): number {
  const mod = ((exponent % 255) + 255) % 255;
  return EXP[mod] ?? 0;
}

/**
 * Computes the Reed-Solomon generator polynomial of degree `ecCount`:
 *   g(x) = (x - α^0)(x - α^1)...(x - α^{ecCount - 1})
 * Returned as coefficients from highest degree (excluding leading 1) down to constant term.
 */
export function rsGenerator(ecCount: number): Uint8Array {
  const coeffs = new Uint8Array(ecCount);
  coeffs[ecCount - 1] = 1;
  let root = 1;
  for (let i = 0; i < ecCount; i++) {
    for (let j = 0; j < ecCount; j++) {
      const current = coeffs[j] ?? 0;
      const next = j + 1 < ecCount ? (coeffs[j + 1] ?? 0) : 0;
      coeffs[j] = gfMul(current, root) ^ next;
    }
    root = gfMul(root, 2);
  }
  return coeffs;
}

/** Computes `ecCount` Reed-Solomon error-correction codewords for `data`. */
export function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = (rem[j + 1] ?? 0) ^ gfMul(gen[j] ?? 0, factor);
    }
    rem[ecCount - 1] = gfMul(gen[ecCount - 1] ?? 0, factor);
  }
  return rem;
}

/**
 * Evaluates the codeword polynomial [data..., ec...] at α^0 .. α^{ecCount - 1}.
 * Every syndrome byte is 0 if and only if the codeword is divisible by the RS generator.
 */
export function rsSyndromes(codeword: Uint8Array, ecCount: number): Uint8Array {
  const out = new Uint8Array(ecCount);
  for (let i = 0; i < ecCount; i++) {
    const x = gfPow(i);
    let acc = 0;
    for (const coeff of codeword) {
      acc = gfMul(acc, x) ^ coeff;
    }
    out[i] = acc;
  }
  return out;
}
