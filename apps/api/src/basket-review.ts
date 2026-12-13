import type { ItemIssue } from './errors.js';

export interface CatalogEntry {
  readonly price_minor: number;
  readonly available: boolean;
}

export interface RequestedLine {
  readonly productId: string;
  readonly expectedUnitMinor: number;
}

/**
 * Lists every product the guest must review before the basket can be accepted: one entry per
 * product, in basket order. An unknown or unavailable product is ITEM_UNAVAILABLE; otherwise a
 * line whose expected price differs from the catalogue is PRICE_CHANGED.
 */
export function reviewBasket(
  lines: readonly RequestedLine[],
  catalog: ReadonlyMap<string, CatalogEntry>,
): ItemIssue[] {
  const issues = new Map<string, ItemIssue>();
  for (const { productId, expectedUnitMinor } of lines) {
    if (issues.has(productId)) continue;
    const product = catalog.get(productId);
    if (!product?.available) issues.set(productId, { productId, reason: 'ITEM_UNAVAILABLE' });
    else if (product.price_minor !== expectedUnitMinor)
      issues.set(productId, {
        productId,
        reason: 'PRICE_CHANGED',
        currentUnitMinor: product.price_minor,
      });
  }
  return [...issues.values()];
}

/** The top-level code: unavailability wins because a refreshed price alone cannot fix it. */
export function issueCode(issues: readonly ItemIssue[]): 'ITEM_UNAVAILABLE' | 'PRICE_CHANGED' {
  return issues.some((i) => i.reason === 'ITEM_UNAVAILABLE') ? 'ITEM_UNAVAILABLE' : 'PRICE_CHANGED';
}
