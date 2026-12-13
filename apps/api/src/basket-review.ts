import {
  canonicalSelections,
  isOrderable,
  validateSelections,
  type MenuOptionGroup,
  type SelectedOption,
  type SelectionInput,
} from '@qr/domain';
import type { ItemIssue, SelectionItemIssue } from './errors.js';

export interface CatalogEntry {
  readonly price_minor: number;
  readonly available: boolean;
  /** The groups the menu offers for the product (loadCatalog); empty without options. */
  readonly groups: readonly MenuOptionGroup[];
}

export interface RequestedLine {
  readonly productId: string;
  readonly expectedUnitMinor: number;
  readonly selections: readonly SelectionInput[];
}

export interface ReviewedLine {
  readonly selected: readonly SelectedOption[];
  /** Menu price plus the selected deltas: what the guest is charged per unit. */
  readonly unitMinor: number;
}

export type BasketReview =
  | { readonly ok: true; readonly lines: readonly ReviewedLine[] }
  | {
      readonly ok: false;
      readonly code: 'ITEM_UNAVAILABLE' | 'PRICE_CHANGED';
      readonly issues: readonly ItemIssue[];
    }
  | {
      readonly ok: false;
      readonly code: 'INVALID_SELECTION';
      readonly issues: readonly SelectionItemIssue[];
    };

/**
 * Decides whether a basket can be charged as the guest confirmed it, line by line in basket
 * order, and in this order of precedence:
 *
 * 1. ITEM_UNAVAILABLE: a product that is unknown here, off sale, or not orderable because a
 *    required group has too few choices on sale. Listed once per product. Lines that are
 *    otherwise valid but stale are listed with it as PRICE_CHANGED, so one refresh fixes both.
 * 2. INVALID_SELECTION: every selection problem of every line (validateSelections).
 * 3. PRICE_CHANGED: the expected unit price differs from the menu price plus the selected
 *    deltas. Listed once per product and selection combination, with the current unit price.
 *
 * Each issue names the first line it was found on (`index`).
 */
export function reviewBasket(
  lines: readonly RequestedLine[],
  catalog: ReadonlyMap<string, CatalogEntry>,
): BasketReview {
  const unavailable = new Map<string, ItemIssue>();
  const stale = new Map<string, ItemIssue>();
  const invalid: SelectionItemIssue[] = [];
  const reviewed: ReviewedLine[] = [];
  lines.forEach(({ productId, expectedUnitMinor, selections }, index) => {
    const product = catalog.get(productId);
    if (!product?.available || !isOrderable(product.groups)) {
      if (!unavailable.has(productId))
        unavailable.set(productId, { index, productId, reason: 'ITEM_UNAVAILABLE' });
      return;
    }
    const result = validateSelections(product.groups, selections);
    if (!result.ok) {
      for (const issue of result.issues) invalid.push({ index, productId, ...issue });
      return;
    }
    const unitMinor = product.price_minor + result.deltaMinor;
    reviewed.push({ selected: result.selected, unitMinor });
    const key = JSON.stringify([productId, canonicalSelections(selections)]);
    if (unitMinor !== expectedUnitMinor && !stale.has(key))
      stale.set(key, { index, productId, reason: 'PRICE_CHANGED', currentUnitMinor: unitMinor });
  });
  if (unavailable.size) {
    const issues = [...unavailable.values(), ...stale.values()].sort((a, b) => a.index - b.index);
    return { ok: false, code: 'ITEM_UNAVAILABLE', issues };
  }
  if (invalid.length) return { ok: false, code: 'INVALID_SELECTION', issues: invalid };
  if (stale.size) return { ok: false, code: 'PRICE_CHANGED', issues: [...stale.values()] };
  return { ok: true, lines: reviewed };
}
