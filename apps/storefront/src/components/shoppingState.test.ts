import { describe, expect, it } from 'vitest';
import type { OptionGroup, Product } from '../types';
import { addLine, emptyCart, lineKey, makeItem, type Cart } from './cart';
import type { LineState } from './lineState';
import {
  acceptCartPrices,
  flagsFromIssues,
  initialShoppingState,
  productQuantities,
  productsWithPlainLine,
  replaceCartLine,
  setCartLineQuantity,
  shoppingReducer,
  type ShoppingState,
} from './shoppingState';
import type { LineIssue } from './submission';

const choice = (id: string, available = true, priceDeltaMinor = 0) => ({
  id,
  name: id,
  available,
  priceDeltaMinor,
});

const milk: OptionGroup = {
  id: 'sut-secimi',
  name: 'Milk',
  min: 0,
  max: 1,
  choices: [choice('laktozsuz'), choice('yulaf', true, 5000), choice('badem', false, 5000)],
};

const toppings: OptionGroup = {
  id: 'ekstralar',
  name: 'Extras',
  min: 0,
  max: 3,
  choices: [choice('sogan'), choice('tursu'), choice('domates')],
};

const doneness: OptionGroup = {
  id: 'pisirme',
  name: 'Doneness',
  min: 1,
  max: 1,
  choices: [choice('az'), choice('orta')],
};

const burger: Product = {
  id: 'burger',
  name: 'Burger',
  categoryId: 'mains',
  priceMinor: 30000,
  available: true,
  optionGroups: [doneness, toppings],
};

const latte: Product = {
  id: 'latte',
  name: 'Latte',
  categoryId: 'drinks',
  priceMinor: 18000,
  available: true,
  optionGroups: [milk],
};

const burgerLine = makeItem(burger, 1, '', [
  { groupId: 'pisirme', choiceIds: ['orta'] },
  { groupId: 'ekstralar', choiceIds: ['sogan', 'tursu'] },
]);

const openBurgerEdit = (lineState: LineState, line = burgerLine) =>
  shoppingReducer(initialShoppingState, {
    type: 'OPEN_PRODUCT',
    product: burger,
    editing: 0,
    line,
    lineState,
  });

describe('shoppingReducer', () => {
  it('opens a new product with reset quantity, note, picks and feedback', () => {
    const dirty: ShoppingState = {
      ...initialShoppingState,
      qty: 4,
      note: 'Previous note',
      chosenPicks: { ekstralar: ['sogan'] },
      showMissing: true,
      refused: ['ekstralar'],
      refusedChoices: { ekstralar: ['sogan'] },
      editing: 2,
      undone: true,
      keepUndo: true,
    };
    const next = shoppingReducer(dirty, { type: 'OPEN_PRODUCT', product: latte });
    expect(next).toMatchObject({
      panel: 'product',
      selected: latte,
      editing: undefined,
      qty: 1,
      note: '',
      chosenPicks: {},
      showMissing: false,
      refused: [],
      refusedChoices: {},
      added: undefined,
      keepUndo: false,
      undone: false,
    });
  });

  it('preloads quantity, note and picks when editing a cart line', () => {
    const line = makeItem(burger, 3, 'Extra hot', burgerLine.selections);
    const next = openBurgerEdit({ kind: 'ok' }, line);
    expect(next).toMatchObject({
      panel: 'product',
      selected: burger,
      editing: 0,
      qty: 3,
      note: 'Extra hot',
      chosenPicks: { pisirme: ['orta'], ekstralar: ['sogan', 'tursu'] },
      refused: [],
      refusedChoices: {},
    });
  });

  it('removes only refused choiceIds and keeps other picks in the group', () => {
    const next = openBurgerEdit({
      kind: 'selection',
      groupIds: ['ekstralar'],
      choiceIdsByGroup: { ekstralar: ['sogan'] },
    });
    expect(next.chosenPicks).toEqual({ pisirme: ['orta'], ekstralar: ['tursu'] });
    expect(next.refusedChoices).toEqual({ ekstralar: ['sogan'] });
    expect(next.refused).toEqual(['ekstralar']);
  });

  it('resets whole group when choiceIds is absent and ignores unknown ids not in the group', () => {
    const wholeGroup = openBurgerEdit({ kind: 'selection', groupIds: ['ekstralar'] });
    expect(wholeGroup.chosenPicks).toEqual({ pisirme: ['orta'] });
    expect(wholeGroup.refused).toEqual(['ekstralar']);
    expect(wholeGroup.refusedChoices).toEqual({});

    const unknownId = openBurgerEdit({
      kind: 'selection',
      groupIds: ['ekstralar'],
      choiceIdsByGroup: { ekstralar: ['hayalet'] },
    });
    expect(unknownId.chosenPicks).toEqual({ pisirme: ['orta'], ekstralar: ['sogan', 'tursu'] });
    expect(unknownId.refusedChoices).toEqual({});
    expect(unknownId.refused).toEqual([]);

    const mixedIds = openBurgerEdit({
      kind: 'selection',
      groupIds: ['ekstralar'],
      choiceIdsByGroup: { ekstralar: ['sogan', 'hayalet'] },
    });
    expect(mixedIds.chosenPicks).toEqual({ pisirme: ['orta'], ekstralar: ['tursu'] });
    expect(mixedIds.refusedChoices).toEqual({ ekstralar: ['sogan'] });
    expect(mixedIds.refused).toEqual(['ekstralar']);
  });

  it('does not flag a newly added required group as refused', () => {
    const line = makeItem(burger, 1, '', [{ groupId: 'ekstralar', choiceIds: ['tursu'] }]);
    const next = openBurgerEdit({ kind: 'selection', groupIds: ['pisirme'] }, line);
    expect(next.refused).toEqual([]);
    expect(next.chosenPicks).toEqual({ ekstralar: ['tursu'] });
  });

  it('updates product draft fields and clears group refusal once touched', () => {
    let state: ShoppingState = {
      ...initialShoppingState,
      panel: 'product',
      chosenPicks: { ekstralar: ['tursu'] },
      refused: ['pisirme', 'ekstralar'],
      refusedChoices: { ekstralar: ['sogan'] },
    };
    state = shoppingReducer(state, { type: 'SET_QTY', qty: 3 });
    state = shoppingReducer(state, { type: 'SET_NOTE', note: 'No ice' });
    state = shoppingReducer(state, { type: 'SHOW_MISSING' });
    expect(state).toMatchObject({ qty: 3, note: 'No ice', showMissing: true });

    state = shoppingReducer(state, {
      type: 'SET_PICKS',
      picks: { ekstralar: ['tursu', 'domates'] },
    });
    expect(state.refused).toEqual(['pisirme']);
    expect(state.refusedChoices).toEqual({ ekstralar: ['sogan'] });

    state = shoppingReducer(state, {
      type: 'SET_PICKS',
      picks: { pisirme: ['orta'], ekstralar: ['tursu', 'domates'] },
    });
    expect(state.refused).toEqual([]);
  });

  it('tracks addition toast, dismiss, keepUndo and undo marker', () => {
    const { added } = addLine(emptyCart(), latte, 1);
    let state = shoppingReducer(
      { ...initialShoppingState, panel: 'product', undone: true },
      { type: 'ITEM_ADDED', addition: added! },
    );
    expect(state).toMatchObject({ panel: null, added, undone: false });

    state = shoppingReducer(state, { type: 'SET_KEEP_UNDO', keep: true });
    expect(state.keepUndo).toBe(true);

    const undone = shoppingReducer(state, { type: 'UNDO_ADDED' });
    expect(undone).toMatchObject({ added: undefined, keepUndo: false, undone: true });
    // Repeating undo with nothing to undo is a no-op.
    expect(shoppingReducer(undone, { type: 'UNDO_ADDED' })).toBe(undone);

    const dismissed = shoppingReducer(state, { type: 'DISMISS_ADDED' });
    expect(dismissed.added).toBeUndefined();
  });

  const openCart = (hasLines: boolean, hasReceipt: boolean, base = initialShoppingState) =>
    shoppingReducer(base, { type: 'OPEN_CART', hasLines, hasReceipt });

  it('handles panel navigation and blocks mutations while busy', () => {
    expect(openCart(false, false, { ...initialShoppingState, undone: true })).toMatchObject({
      panel: 'cart',
      undone: false,
    });
    expect(openCart(false, true).panel).toBe('receipt');
    const withLines = openCart(true, true);
    expect(withLines.panel).toBe('cart');
    expect(shoppingReducer(withLines, { type: 'OPEN_RECEIPT' }).panel).toBe('receipt');
    expect(shoppingReducer(withLines, { type: 'CLOSE_PANEL' }).panel).toBeNull();
    const { added } = addLine(emptyCart(), latte, 1);
    const busy: ShoppingState = { ...initialShoppingState, panel: 'cart', busy: true, added };
    expect(shoppingReducer(busy, { type: 'SUBMIT_START' })).toBe(busy);
    expect(shoppingReducer(busy, { type: 'CLOSE_PANEL' })).toBe(busy);
    expect(shoppingReducer(busy, { type: 'OPEN_RECEIPT' })).toBe(busy);
    expect(shoppingReducer(busy, { type: 'OPEN_PRODUCT', product: latte })).toBe(busy);
    expect(shoppingReducer(busy, { type: 'UNDO_ADDED' })).toBe(busy);
    // A4: applied whenever dispatched; submitFlow keepAsDraft decides, before the cart changes.
    expect(shoppingReducer(busy, { type: 'KEEP_AS_DRAFT' })).toMatchObject({ problem: 'released' });
    expect(shoppingReducer(busy, { type: 'ITEM_ADDED', addition: added! }).panel).toBe('cart');
  });

  it('handles submission lifecycle, server refusals, flags, pending restore and draft release', () => {
    const restored = shoppingReducer(initialShoppingState, {
      type: 'RESTORE_PENDING',
      problem: 'shared',
    });
    expect(restored).toMatchObject({ panel: 'cart', problem: 'shared' });
    let state = shoppingReducer(restored, { type: 'SUBMIT_START' });
    expect(state).toMatchObject({ busy: true, problem: undefined });
    // Second submit while busy is ignored.
    expect(shoppingReducer(state, { type: 'SUBMIT_START' })).toBe(state);
    const flags = new Map<string, LineIssue>([
      ['line-1', { productId: 'latte', kind: 'selection', groupIds: ['sut-secimi'] }],
    ]);
    state = shoppingReducer(state, { type: 'SUBMIT_REFUSED', problem: 'options', flags });
    expect(state).toMatchObject({ problem: 'options', flags });
    // A refusal without issues leaves earlier flags intact.
    state = shoppingReducer(state, { type: 'SUBMIT_REFUSED', problem: 'busy' });
    expect(state).toMatchObject({ problem: 'busy', flags });
    state = shoppingReducer(state, { type: 'SET_PROBLEM', problem: 'recheck' });
    expect(state.problem).toBe('recheck');
    state = shoppingReducer(state, { type: 'SUBMIT_END' });
    expect(state.busy).toBe(false);
    expect(shoppingReducer(state, { type: 'SUBMIT_END' })).toBe(state);
    const updated = shoppingReducer(state, { type: 'LINE_UPDATED', clearedFlagKey: 'line-1' });
    expect(updated).toMatchObject({ problem: undefined, panel: 'cart' });
    expect(updated.flags.size).toBe(0);
    expect(
      shoppingReducer({ ...initialShoppingState, problem: 'invalid' }, { type: 'CLEAR_PROBLEM' })
        .problem,
    ).toBeUndefined();
    const shared = shoppingReducer({ ...initialShoppingState, flags }, { type: 'ADOPT_SHARED' });
    expect(shared.flags.size).toBe(0);
    expect(shared.problem).toBe('shared');
    const draft = shoppingReducer({ ...initialShoppingState, flags }, { type: 'KEEP_AS_DRAFT' });
    expect(draft.flags.size).toBe(0);
    expect(draft.problem).toBe('released');
    const succeeded = shoppingReducer(
      { ...initialShoppingState, busy: true, flags },
      { type: 'SUBMIT_SUCCEEDED' },
    );
    expect(succeeded).toMatchObject({ busy: false, panel: 'receipt' });
    expect(succeeded.flags.size).toBe(0);
  });
});

describe('shoppingState helpers', () => {
  it('maps server refusal issues to line flags while ignoring price issues', () => {
    const a = makeItem(latte, 1, '');
    const b = makeItem(burger, 1, '', [{ groupId: 'pisirme', choiceIds: ['orta'] }]);
    const flags = flagsFromIssues(
      [a, b],
      [
        { index: 0, productId: 'latte', kind: 'price', currentUnitMinor: 19000 },
        {
          index: 1,
          productId: 'burger',
          kind: 'selection',
          groupIds: ['ekstralar'],
          choiceIdsByGroup: { ekstralar: ['sogan'] },
        },
      ],
    );
    expect(flags.has(lineKey(a))).toBe(false);
    expect(flags.get(lineKey(b))).toMatchObject({
      kind: 'selection',
      choiceIdsByGroup: { ekstralar: ['sogan'] },
    });
  });

  it('computes quantities and pure cart line edits preserving line identity', () => {
    const a = makeItem(latte, 2, '');
    const b = makeItem(latte, 1, 'Hot');
    const cart: Cart = { items: [a, b], note: 'Together' };
    expect(productQuantities(cart.items).get('latte')).toBe(3);
    expect(productsWithPlainLine(cart.items).has('latte')).toBe(true);
    // Only customised lines (note or options): "−" has nothing plain to decrement.
    const custom = [makeItem(latte, 1, 'Hot')];
    expect(productsWithPlainLine(custom).has('latte')).toBe(false);
    expect(
      productsWithPlainLine([makeItem(latte, 1, '', [{ groupId: 'g', choiceIds: ['c'] }])]).has(
        'latte',
      ),
    ).toBe(false);

    const replaced = replaceCartLine(cart, 0, latte, 3, 'Warm', [
      { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
    ]);
    expect(lineKey(replaced.items[0]!)).toBe(lineKey(a));
    expect(replaced.items[0]?.expectedUnitMinor).toBe(23000);

    const resized = setCartLineQuantity(cart, 0, 4);
    expect(lineKey(resized.items[0]!)).toBe(lineKey(a));
    expect(resized.items[0]?.quantity).toBe(4);

    const emptied = setCartLineQuantity({ items: [a], note: 'Together' }, 0, 0);
    expect(emptied.items).toEqual([]);
    expect(emptied.note).toBe('');

    const priced = acceptCartPrices(cart, [
      { kind: 'price', currentUnitMinor: 21000 },
      { kind: 'ok' },
    ]);
    expect(lineKey(priced.items[0]!)).toBe(lineKey(a));
    expect(priced.items[0]?.expectedUnitMinor).toBe(21000);
    expect(priced.items[1]).toBe(b);
  });
});

describe('refused choices after a menu refresh', () => {
  const refusedLine = makeItem(burger, 1, '', [
    { groupId: 'pisirme', choiceIds: ['orta'] },
    { groupId: 'ekstralar', choiceIds: ['sogan', 'tursu'] },
  ]);
  const flag: LineIssue = {
    productId: 'burger',
    kind: 'selection',
    index: 0,
    groupIds: ['ekstralar', 'pisirme'],
    choiceIdsByGroup: { ekstralar: ['sogan', 'tursu'] },
  };
  const offering = (available: Record<string, boolean>) =>
    new Map([
      [
        'burger',
        {
          ...burger,
          optionGroups: [
            doneness,
            {
              ...toppings,
              choices: toppings.choices.map((c) => ({ ...c, available: available[c.id] ?? true })),
            },
          ],
        },
      ],
    ]);
  const refusedState = (): ShoppingState => ({
    ...openBurgerEdit({
      kind: 'selection',
      groupIds: ['ekstralar'],
      choiceIdsByGroup: { ekstralar: ['sogan', 'tursu'] },
    }),
    flags: new Map([[lineKey(refusedLine), flag]]),
  });

  it('are offered again once the refreshed menu has them, in the line and in the open panel', () => {
    const before = refusedState();
    expect(before.refusedChoices).toEqual({ ekstralar: ['sogan', 'tursu'] });
    expect(before.refused).toEqual(['ekstralar']);
    const after = shoppingReducer(before, { type: 'MENU_REFRESHED', products: offering({}) });
    expect(after.refusedChoices).toEqual({});
    expect(after.refused).toEqual([]);
    // The group refused without naming a choice stays until the guest edits the line.
    expect(after.flags.get(lineKey(refusedLine))).toEqual({
      productId: 'burger',
      kind: 'selection',
      index: 0,
      groupIds: ['pisirme'],
    });
  });

  it('stay refused while the menu still does not offer them', () => {
    const before = refusedState();
    const partly = shoppingReducer(before, {
      type: 'MENU_REFRESHED',
      products: offering({ tursu: false }),
    });
    expect(partly.refusedChoices).toEqual({ ekstralar: ['tursu'] });
    expect(partly.refused).toEqual(['ekstralar']);
    expect(partly.flags.get(lineKey(refusedLine))?.choiceIdsByGroup).toEqual({
      ekstralar: ['tursu'],
    });
    const unchanged = shoppingReducer(before, {
      type: 'MENU_REFRESHED',
      products: offering({ sogan: false, tursu: false }),
    });
    expect(unchanged).toBe(before);
    // A product the menu no longer has offers nothing again.
    expect(shoppingReducer(before, { type: 'MENU_REFRESHED', products: new Map() })).toBe(before);
  });

  it('drops a line flag whose refusals were all specific choices offered again', () => {
    const only: LineIssue = { ...flag, groupIds: ['ekstralar'] };
    const state: ShoppingState = {
      ...initialShoppingState,
      flags: new Map([[lineKey(refusedLine), only]]),
    };
    const after = shoppingReducer(state, { type: 'MENU_REFRESHED', products: offering({}) });
    expect(after.flags.size).toBe(0);
  });
});
