import type { Product } from '../types';
import {
  lineKey,
  makeItem,
  sameLine,
  setCartLineQuantity,
  type Addition,
  type Cart,
  type CartItem,
} from './cart';
import type { LineState } from './lineState';
import { picksFrom, type Picks, type Selection } from './options';
import { issuesByLine, type LineIssue, type Problem } from './submission';

export { setCartLineQuantity };

export type Panel = 'cart' | 'product' | 'receipt' | 'orders' | 'bill' | null;

export type RefusedChoices = Readonly<Record<string, readonly string[]>>;

export interface ShoppingState {
  readonly panel: Panel;
  readonly selected: Product | undefined;
  readonly editing: number | undefined;
  readonly qty: number;
  readonly note: string;
  readonly chosenPicks: Picks;
  readonly showMissing: boolean;
  /** Option groups whose earlier choice was refused, until the guest touches them. */
  readonly refused: readonly string[];
  /** Specific refused choices per group, kept unselectable while editing the line. */
  readonly refusedChoices: RefusedChoices;
  readonly busy: boolean;
  readonly problem: Problem | undefined;
  /** What the server last reported, per basket line (lineKey). */
  readonly flags: ReadonlyMap<string, LineIssue>;
  readonly added: Addition | undefined;
  readonly keepUndo: boolean;
  readonly undone: boolean;
}

export type ShoppingAction =
  | { type: 'RESTORE_PENDING'; problem: 'retry' | 'shared' }
  | { type: 'OPEN_CART'; hasLines: boolean; hasReceipt: boolean }
  | { type: 'OPEN_RECEIPT' }
  | { type: 'OPEN_ORDERS' }
  | { type: 'OPEN_BILL' }
  | {
      type: 'OPEN_PRODUCT';
      product: Product;
      editing?: number | undefined;
      line?: CartItem | undefined;
      lineState?: LineState | undefined;
    }
  | { type: 'CLOSE_PANEL' }
  | { type: 'SET_QTY'; qty: number }
  | { type: 'SET_NOTE'; note: string }
  | { type: 'SET_PICKS'; picks: Picks }
  | { type: 'SHOW_MISSING' }
  | { type: 'ITEM_ADDED'; addition: Addition }
  | { type: 'DISMISS_ADDED' }
  | { type: 'SET_KEEP_UNDO'; keep: boolean }
  | { type: 'UNDO_ADDED' }
  | { type: 'LINE_UPDATED'; clearedFlagKey?: string | undefined }
  | { type: 'CLEAR_PROBLEM' }
  | { type: 'ADOPT_SHARED' }
  | { type: 'SUBMIT_START' }
  | { type: 'SUBMIT_SUCCEEDED' }
  | {
      type: 'SUBMIT_REFUSED';
      problem: Problem;
      flags?: ReadonlyMap<string, LineIssue> | undefined;
    }
  | { type: 'SET_PROBLEM'; problem: Problem }
  | { type: 'SUBMIT_END' }
  | { type: 'KEEP_AS_DRAFT' }
  | { type: 'MENU_REFRESHED'; products: ReadonlyMap<string, Product> };

export const initialShoppingState: ShoppingState = {
  panel: null,
  selected: undefined,
  editing: undefined,
  qty: 1,
  note: '',
  chosenPicks: {},
  showMissing: false,
  refused: [],
  refusedChoices: {},
  busy: false,
  problem: undefined,
  flags: new Map(),
  added: undefined,
  keepUndo: false,
  undone: false,
};

export function flagsFromIssues(
  items: readonly CartItem[],
  issues: readonly LineIssue[],
): ReadonlyMap<string, LineIssue> {
  const byLine = issuesByLine(items, issues);
  return new Map(
    items.flatMap((line, i) => {
      const issue = byLine[i];
      return issue && issue.kind !== 'price' ? [[lineKey(line), issue] as const] : [];
    }),
  );
}

export function productQuantities(lines: readonly CartItem[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines)
    counts.set(line.productId, (counts.get(line.productId) ?? 0) + line.quantity);
  return counts;
}

/** Products with a plain line (no options, empty line note), which the row's "−" can decrement. */
export function productsWithPlainLine(lines: readonly CartItem[]): ReadonlySet<string> {
  return new Set(
    lines
      .filter((line) => line.selections.length === 0 && line.note === '')
      .map((line) => line.productId),
  );
}

export function replaceCartLine(
  cart: Cart,
  index: number,
  product: Product,
  qty: number,
  note: string,
  selections: readonly Selection[],
): Cart {
  return {
    ...cart,
    items: cart.items.map((line, i) =>
      i === index ? sameLine(line, makeItem(product, qty, note, selections)) : line,
    ),
  };
}

export function acceptCartPrices(cart: Cart, states: readonly LineState[]): Cart {
  return {
    ...cart,
    items: cart.items.map((line, i) => {
      const state = states[i];
      return state?.kind === 'price'
        ? sameLine(line, { ...line, expectedUnitMinor: state.currentUnitMinor })
        : line;
    }),
  };
}

function sameGroupPick(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function shoppingReducer(state: ShoppingState, action: ShoppingAction): ShoppingState {
  switch (action.type) {
    case 'RESTORE_PENDING':
      return { ...state, panel: 'cart', problem: action.problem };

    case 'OPEN_CART':
      return {
        ...state,
        added: undefined,
        keepUndo: false,
        undone: false,
        panel: !action.hasLines && action.hasReceipt ? 'receipt' : 'cart',
      };

    case 'OPEN_RECEIPT':
      return state.busy ? state : { ...state, panel: 'receipt' };

    case 'OPEN_ORDERS':
      return state.busy ? state : { ...state, panel: 'orders' };

    case 'OPEN_BILL':
      return state.busy ? state : { ...state, panel: 'bill' };

    case 'OPEN_PRODUCT': {
      if (state.busy) return state;
      const { product, editing, line, lineState } = action;
      const choiceMap = lineState?.kind === 'selection' ? lineState.choiceIdsByGroup : undefined;
      const allRefusedGroups = lineState?.kind === 'selection' ? lineState.groupIds : [];
      const wholeReset = allRefusedGroups.filter((id) => !choiceMap?.[id]?.length);
      const refusedChoices: Record<string, readonly string[]> = {};
      if (choiceMap) {
        for (const group of product.optionGroups) {
          const raw = choiceMap[group.id];
          if (!raw?.length) continue;
          const validIds = raw.filter((id) => group.choices.some((c) => c.id === id));
          if (validIds.length) refusedChoices[group.id] = validIds;
        }
      }
      const chosenPicks = picksFrom(
        product.optionGroups,
        line?.selections ?? [],
        wholeReset,
        refusedChoices,
      );
      // "No longer available" only where the line had chosen something refused; a group that is
      // new or newly required is simply missing.
      const refused = allRefusedGroups.filter((id) => {
        const entry = line?.selections.find((s) => s.groupId === id);
        if (!entry) return false;
        const specific = choiceMap?.[id];
        return !specific?.length || specific.some((choiceId) => entry.choiceIds.includes(choiceId));
      });
      return {
        ...state,
        added: undefined,
        keepUndo: false,
        undone: false,
        selected: product,
        editing,
        qty: line?.quantity ?? 1,
        note: line?.note ?? '',
        chosenPicks,
        refused,
        refusedChoices,
        showMissing: false,
        panel: 'product',
      };
    }

    case 'CLOSE_PANEL':
      return state.busy ? state : { ...state, panel: null };

    case 'SET_QTY':
      return { ...state, qty: action.qty };

    case 'SET_NOTE':
      return { ...state, note: action.note };

    case 'SET_PICKS': {
      const refused = state.refused.filter((groupId) =>
        sameGroupPick(state.chosenPicks[groupId], action.picks[groupId]),
      );
      return { ...state, chosenPicks: action.picks, refused };
    }

    case 'SHOW_MISSING':
      return { ...state, showMissing: true };

    case 'ITEM_ADDED':
      return {
        ...state,
        undone: false,
        added: action.addition,
        panel: state.busy ? state.panel : null,
      };

    case 'DISMISS_ADDED':
      return { ...state, added: undefined };

    case 'SET_KEEP_UNDO':
      return { ...state, keepUndo: action.keep };

    case 'UNDO_ADDED':
      if (!state.added || state.busy) return state;
      return { ...state, added: undefined, keepUndo: false, undone: true };

    case 'LINE_UPDATED': {
      const { clearedFlagKey } = action;
      const flags =
        clearedFlagKey && state.flags.has(clearedFlagKey)
          ? new Map([...state.flags].filter(([key]) => key !== clearedFlagKey))
          : state.flags;
      return { ...state, flags, problem: undefined, panel: 'cart' };
    }

    case 'CLEAR_PROBLEM':
      return { ...state, problem: undefined };

    case 'ADOPT_SHARED':
      return { ...state, flags: new Map(), problem: 'shared' };

    case 'SUBMIT_START':
      return state.busy ? state : { ...state, busy: true, problem: undefined };

    case 'SUBMIT_SUCCEEDED':
      return { ...state, flags: new Map(), panel: 'receipt', busy: false };

    case 'SUBMIT_REFUSED':
      return {
        ...state,
        problem: action.problem,
        flags: action.flags ?? state.flags,
      };

    case 'SET_PROBLEM':
      return { ...state, problem: action.problem };

    case 'SUBMIT_END':
      return state.busy ? { ...state, busy: false } : state;

    case 'KEEP_AS_DRAFT':
      // Whether to keep the attempt as a draft is decided once, before the cart is written
      // (submitFlow keepAsDraft); the state follows that cart unconditionally.
      return { ...state, flags: new Map(), problem: 'released' };

    case 'MENU_REFRESHED':
      return withoutOfferedRefusals(state, action.products);
  }
}

/** Whether the menu offers `choiceId` in group `groupId` of `product` (and can be chosen). */
function offered(product: Product | undefined, groupId: string, choiceId: string): boolean {
  const group = product?.optionGroups.find((g) => g.id === groupId);
  return !!group?.choices.some((c) => c.id === choiceId && c.available);
}

/**
 * Forgets the choices the server refused that the refreshed menu offers again (in the line flags
 * and in an open product panel), so they are neither kept unselectable nor block the line. A
 * refusal of a whole group (no choice named) stays until the guest edits the line.
 */
export function withoutOfferedRefusals(
  state: ShoppingState,
  products: ReadonlyMap<string, Product>,
): ShoppingState {
  let flagsChanged = false;
  const flags = new Map<string, LineIssue>();
  for (const [key, issue] of state.flags) {
    if (issue.kind !== 'selection' || !issue.choiceIdsByGroup) {
      flags.set(key, issue);
      continue;
    }
    const product = products.get(issue.productId);
    const choiceIdsByGroup: Record<string, string[]> = {};
    const groupIds: string[] = [];
    let changed = false;
    for (const groupId of issue.groupIds ?? []) {
      const named = issue.choiceIdsByGroup[groupId];
      if (!named) {
        groupIds.push(groupId);
        continue;
      }
      const still = named.filter((id) => !offered(product, groupId, id));
      if (still.length !== named.length) changed = true;
      if (still.length) {
        groupIds.push(groupId);
        choiceIdsByGroup[groupId] = still;
      }
    }
    if (!changed) {
      flags.set(key, issue);
      continue;
    }
    flagsChanged = true;
    if (!groupIds.length) continue;
    const { choiceIdsByGroup: _old, groupIds: _groups, ...rest } = issue;
    flags.set(key, {
      ...rest,
      groupIds,
      ...(Object.keys(choiceIdsByGroup).length ? { choiceIdsByGroup } : {}),
    });
  }

  const selected = state.selected && products.get(state.selected.id);
  const refusedChoices: Record<string, readonly string[]> = {};
  let panelChanged = false;
  for (const [groupId, ids] of Object.entries(state.refusedChoices)) {
    const still = ids.filter((id) => !offered(selected, groupId, id));
    if (still.length !== ids.length) panelChanged = true;
    if (still.length) refusedChoices[groupId] = still;
  }
  // A group marked refused for specific choices is no longer refused once they are offered.
  const refused = state.refused.filter(
    (groupId) => !state.refusedChoices[groupId] || !!refusedChoices[groupId],
  );
  if (!flagsChanged && !panelChanged) return state;
  return {
    ...state,
    flags: flagsChanged ? flags : state.flags,
    ...(panelChanged ? { refusedChoices, refused } : {}),
  };
}
