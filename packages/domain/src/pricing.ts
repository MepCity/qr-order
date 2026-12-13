/** All prices are nonnegative integers in the currency's minor unit (kuruş for TRY). */
function checkedCents(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('Fiyat, negatif olmayan güvenli bir tam sayı olmalıdır.');
  }
  return value;
}

export function sumCents(amounts: readonly number[]): number {
  let total = 0;
  for (const amount of amounts) total = checkedCents(total + checkedCents(amount));
  return total;
}

export interface LineInput {
  /** Base price from the trusted catalogue, before extras. */
  readonly unitPriceCents: number;
  readonly quantity: number;
  /** Each selected extra applies to every unit of this line. */
  readonly extraCents?: readonly number[];
  readonly note?: string;
}

export interface PricedLine {
  /** Includes all selected extras. */
  readonly unitPriceCents: number;
  readonly quantity: number;
  readonly note: string;
  readonly totalCents: number;
}

export function priceLine(input: LineInput): PricedLine {
  const { unitPriceCents: base, quantity, extraCents = [], note = '' } = input;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new RangeError('Ürün adedi 1 ile 20 arasında bir tam sayı olmalıdır.');
  }
  if (typeof note !== 'string') throw new TypeError('Ürün notu metin olmalıdır.');
  const normalized = note.replace(/\r\n?/g, '\n').trim();
  // Count Unicode code points so a supplementary character counts once.
  if (Array.from(normalized).length > 300) {
    throw new RangeError('Ürün notu en fazla 300 karakter olabilir.');
  }

  const unitPriceCents = sumCents([base, sumCents(extraCents)]);
  return Object.freeze({
    unitPriceCents,
    quantity,
    note: normalized,
    totalCents: checkedCents(unitPriceCents * quantity),
  });
}
