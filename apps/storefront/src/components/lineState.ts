import type { Product } from '../types';
import type { CartItem } from './cart';
import { selectionProblems, unitPrice } from './options';
import type { LineIssue } from './submission';

/**
 * What a basket line needs from the guest before it can be sent, most serious first:
 * - unavailable: the product is gone or off sale; the line has to be removed.
 * - selection: its options no longer fit the menu or the server refused them; choose again
 *   (`groupIds`: the groups to choose again, when known).
 * - note: the line has a note and the point no longer takes notes; it has to be removed.
 * - price: the unit price, options included, differs from what the guest confirmed.
 *
 * `product` must come from a menu at least as new as the server's last answer: after a refusal
 * the menu is fetched again (Storefront refreshMenu), so prices are always the menu's. `flag`
 * keeps what the server refused (unavailable, selection) until the guest deals with that line;
 * a server price is never used, the refreshed menu has it.
 */
export type LineState =
  | { kind: 'ok' }
  | { kind: 'unavailable' }
  | {
      kind: 'selection';
      groupIds: string[];
      choiceIdsByGroup?: Readonly<Record<string, readonly string[]>>;
    }
  | { kind: 'note' }
  | { kind: 'price'; currentUnitMinor: number };

export function lineState(
  line: CartItem,
  product: Product | undefined,
  flag?: LineIssue,
  notesEnabled = true,
): LineState {
  if (!product?.available || flag?.kind === 'unavailable') return { kind: 'unavailable' };
  const problems = selectionProblems(product.optionGroups, line.selections);
  if (problems.length || flag?.kind === 'selection') {
    const groupIds = new Set<string>();
    for (const problem of problems) if (problem.groupId) groupIds.add(problem.groupId);
    if (flag?.kind === 'selection') for (const id of flag.groupIds ?? []) groupIds.add(id);
    const choiceIdsByGroup = flag?.kind === 'selection' ? flag.choiceIdsByGroup : undefined;
    return choiceIdsByGroup
      ? { kind: 'selection', groupIds: [...groupIds], choiceIdsByGroup }
      : { kind: 'selection', groupIds: [...groupIds] };
  }
  if (!notesEnabled && line.note) return { kind: 'note' };
  const current = unitPrice(product, line.selections);
  return current === line.expectedUnitMinor
    ? { kind: 'ok' }
    : { kind: 'price', currentUnitMinor: current };
}
