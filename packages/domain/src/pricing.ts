import { MIN_UNIT_PRICE_MINOR, ORDER_LIMITS } from './limits.js';
import { normalizeNote } from './note.js';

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
  /** Base price from the trusted catalogue, before extras. At least MIN_UNIT_PRICE_MINOR. */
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
  const { minQuantity, maxQuantity } = ORDER_LIMITS;
  if (!Number.isInteger(quantity) || quantity < minQuantity || quantity > maxQuantity) {
    throw new RangeError(
      `Ürün adedi ${minQuantity} ile ${maxQuantity} arasında bir tam sayı olmalıdır.`,
    );
  }
  if (checkedCents(base) < MIN_UNIT_PRICE_MINOR) {
    throw new RangeError('Satılan ürünün fiyatı sıfır olamaz.');
  }
  if (typeof note !== 'string') throw new TypeError('Ürün notu metin olmalıdır.');
  const normalized = normalizeNote(note);

  const unitPriceCents = sumCents([base, sumCents(extraCents)]);
  return Object.freeze({
    unitPriceCents,
    quantity,
    note: normalized,
    totalCents: checkedCents(unitPriceCents * quantity),
  });
}
