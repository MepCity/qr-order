import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OptionGroup, Product } from '../types';
import {
  ApiError,
  addLine,
  addProduct,
  attemptFor,
  makeItem,
  readCart,
  saveCart,
  totals,
  undoAddition,
  type Cart,
} from './cart';
import { lineState } from './lineState';
import { isApiMenu, toMenuData, type ApiMenu } from './menuData';
import {
  chosenLabels,
  missingGroups,
  normalizeSelections,
  picksFrom,
  prunePicks,
  requiresChoice,
  selectionKey,
  selectionProblem,
  selectionProblems,
  toSelections,
  togglePick,
  unitPrice,
  validSelections,
} from './options';
import { adoptPending, readPending, savePending } from './pending';
import { classifyFailure, issuesByLine, lineIssues } from './submission';

const choice = (id: string, priceDeltaMinor = 0, available = true) => ({
  id,
  name: id,
  priceDeltaMinor,
  available,
});
const milk: OptionGroup = {
  id: 'sut-secimi',
  name: 'Süt seçimi',
  min: 0,
  max: 1,
  choices: [choice('laktozsuz'), choice('yulaf', 5000), choice('badem', 5000, false)],
};
const shot: OptionGroup = {
  id: 'ek-shot',
  name: 'Ek shot',
  min: 0,
  max: 1,
  choices: [choice('tek', 4000), choice('cift', 6000)],
};
const doneness: OptionGroup = {
  id: 'pisirme-derecesi',
  name: 'Pişirme derecesi',
  min: 1,
  max: 1,
  choices: [choice('az'), choice('orta'), choice('iyi')],
};
const leaveOut: OptionGroup = {
  id: 'cikarilacak-malzeme',
  name: 'Çıkarılacak malzeme',
  min: 0,
  max: 2,
  choices: [choice('sogan'), choice('tursu'), choice('domates')],
};
const latte: Product = {
  id: 'latte',
  name: 'Latte',
  categoryId: 'sicak',
  priceMinor: 18000,
  available: true,
  optionGroups: [milk, shot],
};
const burger: Product = {
  id: 'klasik-burger',
  name: 'Klasik Burger',
  categoryId: 'burger',
  priceMinor: 37000,
  available: true,
  optionGroups: [doneness, leaveOut],
};
const oat = [{ groupId: 'sut-secimi', choiceIds: ['yulaf'] }];
const oatDouble = [
  { groupId: 'ek-shot', choiceIds: ['cift'] },
  { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
];
const medium = [{ groupId: 'pisirme-derecesi', choiceIds: ['orta'] }];

function installStorage(name: 'localStorage' | 'sessionStorage') {
  const memory = new Map<string, string>();
  vi.stubGlobal(name, {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  return memory;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('selection rules', () => {
  it('keeps one order-independent form without empty groups', () => {
    const shuffled = [
      { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
      { groupId: 'cikarilacak-malzeme', choiceIds: [] },
      { groupId: 'ek-shot', choiceIds: ['cift'] },
    ];
    expect(normalizeSelections(shuffled)).toEqual(oatDouble);
    expect(selectionKey(shuffled)).toBe(selectionKey(oatDouble));
    expect(selectionKey([{ groupId: 'cikarilacak-malzeme', choiceIds: ['tursu', 'sogan'] }])).toBe(
      selectionKey([{ groupId: 'cikarilacak-malzeme', choiceIds: ['sogan', 'tursu'] }]),
    );
    expect(selectionKey(oat)).not.toBe(selectionKey(oatDouble));
  });

  it('prices the line as the menu price plus the chosen deltas', () => {
    expect(unitPrice(latte, [])).toBe(18000);
    expect(unitPrice(latte, oat)).toBe(23000);
    expect(unitPrice(latte, oatDouble)).toBe(29000);
    expect(makeItem(latte, 2, '', oatDouble)).toEqual({
      productId: 'latte',
      expectedUnitMinor: 29000,
      quantity: 2,
      note: '',
      selections: oatDouble,
    });
  });

  it('finds what the server would refuse, in its order', () => {
    expect(selectionProblem(burger.optionGroups, medium)).toBeUndefined();
    expect(selectionProblem(burger.optionGroups, [])).toEqual({
      reason: 'MIN_NOT_MET',
      groupId: 'pisirme-derecesi',
    });
    expect(selectionProblem(latte.optionGroups, [{ groupId: 'x', choiceIds: ['a'] }])).toEqual({
      reason: 'UNKNOWN_GROUP',
      groupId: 'x',
    });
    expect(
      selectionProblem(latte.optionGroups, [{ groupId: 'sut-secimi', choiceIds: ['inek'] }]),
    ).toMatchObject({ reason: 'UNKNOWN_CHOICE' });
    expect(
      selectionProblem(latte.optionGroups, [{ groupId: 'sut-secimi', choiceIds: ['badem'] }]),
    ).toMatchObject({ reason: 'CHOICE_UNAVAILABLE' });
    expect(
      selectionProblem(latte.optionGroups, [
        { groupId: 'sut-secimi', choiceIds: ['yulaf', 'laktozsuz'] },
      ]),
    ).toMatchObject({ reason: 'MAX_EXCEEDED' });
    expect(selectionProblem(latte.optionGroups, [...oat, ...oat])).toMatchObject({
      reason: 'DUPLICATE',
    });
    // Every refused group, once; an entry without choices selects nothing (as on the server).
    expect(
      selectionProblems(burger.optionGroups, [
        { groupId: 'cikarilacak-malzeme', choiceIds: ['peynir'] },
        { groupId: 'pisirme-derecesi', choiceIds: [] },
      ]),
    ).toEqual([
      { reason: 'UNKNOWN_CHOICE', groupId: 'cikarilacak-malzeme' },
      { reason: 'MIN_NOT_MET', groupId: 'pisirme-derecesi' },
    ]);
    expect(selectionProblems(latte.optionGroups, [{ groupId: 'gone', choiceIds: [] }])).toEqual([]);
  });

  it('only asks for a choice when a group is required', () => {
    expect(requiresChoice(burger)).toBe(true);
    expect(requiresChoice(latte)).toBe(false);
    expect(requiresChoice({ ...latte, optionGroups: [] })).toBe(false);
  });

  it('toggles single and multiple choice groups within their limits', () => {
    let picks = togglePick({}, milk, 'yulaf', true);
    expect(picks).toEqual({ 'sut-secimi': ['yulaf'] });
    picks = togglePick(picks, milk, 'laktozsuz', true);
    expect(picks).toEqual({ 'sut-secimi': ['laktozsuz'] });
    // An optional single choice can be taken back with "None".
    expect(togglePick(picks, milk, null, true)).toEqual({ 'sut-secimi': [] });
    // A required one cannot be emptied.
    const done = togglePick({}, doneness, 'orta', true);
    expect(togglePick(done, doneness, null, true)).toBe(done);
    // Unavailable choices never enter.
    expect(togglePick({}, milk, 'badem', true)).toEqual({});
    let many = togglePick({}, leaveOut, 'sogan', true);
    many = togglePick(many, leaveOut, 'tursu', true);
    expect(togglePick(many, leaveOut, 'domates', true)).toBe(many);
    expect(togglePick(many, leaveOut, 'sogan', false)).toEqual({
      'cikarilacak-malzeme': ['tursu'],
    });
  });

  it('names the required groups that are still empty', () => {
    expect(missingGroups(burger.optionGroups, {}).map((g) => g.id)).toEqual(['pisirme-derecesi']);
    expect(missingGroups(burger.optionGroups, { 'pisirme-derecesi': ['az'] })).toEqual([]);
    expect(missingGroups(latte.optionGroups, {})).toEqual([]);
  });

  it('opens a line on what can still be chosen and resets the refused group', () => {
    const stale = [
      { groupId: 'sut-secimi', choiceIds: ['badem'] },
      { groupId: 'ek-shot', choiceIds: ['tek'] },
      { groupId: 'gone', choiceIds: ['x'] },
    ];
    expect(picksFrom(latte.optionGroups, stale)).toEqual({ 'ek-shot': ['tek'] });
    expect(picksFrom(latte.optionGroups, oatDouble, ['ek-shot'])).toEqual({
      'sut-secimi': ['yulaf'],
    });
    expect(picksFrom(latte.optionGroups, oatDouble, ['ek-shot', 'sut-secimi'])).toEqual({});
    // A refreshed menu prunes what is no longer offered; an emptied group stays empty.
    expect(
      prunePicks([{ ...milk, choices: [choice('yulaf', 5000, false)] }], {
        'sut-secimi': ['yulaf'],
        'ek-shot': ['tek'],
      }),
    ).toEqual({ 'sut-secimi': [] });
    expect(
      toSelections(latte.optionGroups, { 'ek-shot': ['cift'], 'sut-secimi': ['yulaf'] }),
    ).toEqual(oatDouble);
  });

  it('drops only refused choiceIds while keeping other picks and ignoring ids not in the group', () => {
    const picked = [{ groupId: 'cikarilacak-malzeme', choiceIds: ['sogan', 'tursu'] }];
    // choiceIds present: removes only the refused choice and keeps the rest.
    expect(picksFrom([leaveOut], picked, [], { 'cikarilacak-malzeme': ['sogan'] })).toEqual({
      'cikarilacak-malzeme': ['tursu'],
    });
    // choiceIds absent: whole-group reset clears every pick in the group.
    expect(picksFrom([leaveOut], picked, ['cikarilacak-malzeme'])).toEqual({});
    // Ids not in the group are ignored without dropping valid picks.
    expect(picksFrom([leaveOut], picked, [], { 'cikarilacak-malzeme': ['peynir'] })).toEqual({
      'cikarilacak-malzeme': ['sogan', 'tursu'],
    });
    expect(
      picksFrom([leaveOut], picked, [], { 'cikarilacak-malzeme': ['sogan', 'peynir'] }),
    ).toEqual({ 'cikarilacak-malzeme': ['tursu'] });
    // Refused choices cannot be picked back in and are dropped by prunePicks.
    expect(togglePick({}, leaveOut, 'sogan', true, ['sogan'])).toEqual({});
    expect(
      prunePicks(
        [leaveOut],
        { 'cikarilacak-malzeme': ['sogan', 'tursu'] },
        {
          'cikarilacak-malzeme': ['sogan'],
        },
      ),
    ).toEqual({ 'cikarilacak-malzeme': ['tursu'] });
  });

  it('labels a line with today’s names in menu order', () => {
    expect(chosenLabels(latte, oatDouble)).toEqual([
      {
        groupId: 'sut-secimi',
        choiceId: 'yulaf',
        group: 'Süt seçimi',
        choice: 'yulaf',
        deltaMinor: 5000,
      },
      {
        groupId: 'ek-shot',
        choiceId: 'cift',
        group: 'Ek shot',
        choice: 'cift',
        deltaMinor: 6000,
      },
    ]);
    // The same line in another language: only the menu's names change, the line does not.
    const english: Product = {
      ...latte,
      optionGroups: latte.optionGroups.map((group) => ({
        ...group,
        name: group.id === 'sut-secimi' ? 'Milk' : 'Extra shot',
        choices: group.choices.map((c) => ({ ...c, name: c.id.toUpperCase() })),
      })),
    };
    expect(chosenLabels(english, oatDouble).map((l) => l.group + ': ' + l.choice)).toEqual([
      'Milk: YULAF',
      'Extra shot: CIFT',
    ]);
    expect(chosenLabels(undefined, oat)).toEqual([
      {
        groupId: 'sut-secimi',
        choiceId: 'yulaf',
        group: 'sut-secimi',
        choice: 'yulaf',
        deltaMinor: 0,
      },
    ]);
  });

  it('accepts only well-formed selections from storage', () => {
    expect(validSelections([])).toBe(true);
    expect(validSelections(oatDouble)).toBe(true);
    for (const bad of [
      undefined,
      {},
      [null],
      [{ groupId: 'Süt', choiceIds: [] }],
      [{ groupId: 'sut', choiceIds: 'yulaf' }],
      [{ groupId: 'sut', choiceIds: [1] }],
      Array.from({ length: 11 }, (_, i) => ({ groupId: 'g' + i, choiceIds: ['a'] })),
      [{ groupId: 'g', choiceIds: Array.from({ length: 21 }, (_, i) => 'c' + i) }],
    ])
      expect(validSelections(bad)).toBe(false);
  });
});

describe('basket lines with options', () => {
  const empty: Cart = { items: [], note: '' };

  it('merges the same choices in any order and keeps different ones apart', () => {
    let cart = addProduct(empty, latte, 1, '', oatDouble);
    cart = addProduct(cart, latte, 2, '', [...oatDouble].reverse());
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]).toMatchObject({ quantity: 3, expectedUnitMinor: 29000 });
    cart = addProduct(cart, latte, 1, '', oat);
    cart = addProduct(cart, latte, 1, '');
    cart = addProduct(cart, latte, 1, 'Sıcak olsun', oat);
    expect(cart.items.map((i) => [i.quantity, i.expectedUnitMinor, i.note])).toEqual([
      [3, 29000, ''],
      [1, 23000, ''],
      [1, 18000, ''],
      [1, 23000, 'Sıcak olsun'],
    ]);
    expect(totals(cart.items).totalMinor).toBe(3 * 29000 + 23000 + 18000 + 23000);
  });

  it('undoes only what an addition merged into a line with options', () => {
    const first = addProduct(empty, latte, 2, '', oat);
    const { cart: merged, added } = addLine(first, latte, 3, '', oat);
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]?.quantity).toBe(5);
    expect(added?.quantity).toBe(3);
    expect(undoAddition(merged, added!)).toEqual(first);
  });

  it('keeps an edited line apart even when it becomes a copy of another (merging is on add)', () => {
    const cart = addProduct(addProduct(empty, latte, 1, '', oat), latte, 1, '');
    // Shopping saves an edit by replacing the line in place (makeItem + sameLine).
    const edited = cart.items.map((line, i) => (i === 1 ? makeItem(latte, 1, '', oat) : line));
    expect(edited.map((l) => [l.quantity, l.expectedUnitMinor])).toEqual([
      [1, 23000],
      [1, 23000],
    ]);
    // Adding the same again grows the first equal line only.
    expect(addProduct({ ...cart, items: edited }, latte, 1, '', oat).items[0]?.quantity).toBe(2);
  });

  it('discards a stored receipt whose lines or selections are malformed', () => {
    const memory = installStorage('sessionStorage');
    const receipt = {
      id: 'r1',
      state: 'AWAITING_STAFF',
      method: 'PAY_LATER',
      currency: 'TRY',
      totalMinor: 23000,
      note: '',
      createdAt: '2026-12-13T12:00:00.000Z',
      items: [
        {
          productId: 'latte',
          name: 'Latte',
          quantity: 1,
          unitMinor: 23000,
          note: '',
          selections: [
            { groupName: 'Süt seçimi', choiceName: 'Yulaf sütü', priceDeltaMinor: 5000 },
          ],
        },
      ],
    };
    saveCart('salon-12', { ...empty, receipt } as Cart);
    expect(readCart('salon-12').receipt).toEqual(receipt);
    const key = [...memory.keys()][0]!;
    const line = receipt.items[0]!;
    for (const items of [
      [{ ...line, selections: undefined }],
      [{ ...line, selections: [{ groupName: 'Süt' }] }],
      [{ ...line, unitMinor: '230' }],
      [null],
    ]) {
      memory.set(key, JSON.stringify({ ...empty, receipt: { ...receipt, items } }));
      expect(readCart('salon-12')).toEqual(empty);
    }
  });

  it('never adds a product without its required choice or with an unavailable one', () => {
    expect(addLine(empty, burger).added).toBeUndefined();
    expect(addProduct(empty, burger)).toBe(empty);
    expect(addProduct(empty, latte, 1, '', [{ groupId: 'sut-secimi', choiceIds: ['badem'] }])).toBe(
      empty,
    );
    const { cart, added } = addLine(empty, burger, 1, '', medium);
    expect(cart.items).toEqual([makeItem(burger, 1, '', medium)]);
    expect(undoAddition(cart, added!)).toEqual(empty);
  });

  it('stores and restores selections, and discards a cart stored before options', () => {
    const memory = installStorage('sessionStorage');
    const cart = addProduct(addProduct(empty, latte, 1, '', oat), burger, 2, '', medium);
    expect(saveCart('salon-12', cart)).toBe(true);
    expect(readCart('salon-12')).toEqual(cart);
    const [key] = [...memory.keys()];
    expect(key).toBe('qr:cart:v4:salon-12');
    const old = {
      ...cart,
      items: cart.items.map(({ selections: _selections, ...line }) => line),
    };
    memory.set(key!, JSON.stringify(old));
    expect(readCart('salon-12')).toEqual({ items: [], note: '' });
  });

  it('keeps selections in the pending attempt across tabs and in the request body', () => {
    installStorage('localStorage');
    const now = Date.now();
    const cart = addProduct(empty, latte, 1, '', oatDouble);
    const attempt = attemptFor(cart, 'PAY_LATER', '1'.repeat(32), 'TRY');
    expect(attempt.body.items[0]?.selections).toEqual(oatDouble);
    const token = 'b'.repeat(64);
    expect(savePending('salon-12', { ...attempt, token, expiresAt: now + 1000 })).toBe(true);
    const stored = readPending('salon-12', now);
    expect(stored?.body.items).toEqual(cart.items);
    const adopted = adoptPending(empty, stored);
    expect(adopted.items[0]?.selections).toEqual(oatDouble);
    expect(JSON.parse(JSON.stringify(adopted.pending!.body)).items[0]).toEqual({
      productId: 'latte',
      expectedUnitMinor: 29000,
      quantity: 1,
      note: '',
      selections: oatDouble,
    });
  });
});

describe('server issues on option lines', () => {
  const lines = [
    makeItem(latte, 1, '', oat),
    makeItem(latte, 1, ''),
    makeItem(latte, 2, 'Sıcak', oat),
    makeItem(burger, 1, '', medium),
  ];

  it('reads INVALID_SELECTION details and asks for new choices', () => {
    const details = {
      items: [
        {
          index: 3,
          productId: 'klasik-burger',
          groupId: 'pisirme-derecesi',
          reason: 'CHOICE_UNAVAILABLE',
        },
        { index: -1, productId: 'latte', reason: 'UNKNOWN_GROUP' },
        { productId: 9 },
      ],
    };
    expect(
      classifyFailure(new ApiError(422, 'INVALID_SELECTION', details), {
        retrying: false,
        sent: true,
      }),
    ).toEqual({
      problem: 'options',
      dropPending: true,
      dropToken: false,
      issues: [
        {
          productId: 'klasik-burger',
          kind: 'selection',
          index: 3,
          groupIds: ['pisirme-derecesi'],
          reason: 'CHOICE_UNAVAILABLE',
        },
        { productId: 'latte', kind: 'selection', reason: 'UNKNOWN_GROUP' },
      ],
    });
    expect(
      classifyFailure(new ApiError(422, 'INVALID_SELECTION'), { retrying: false, sent: true })
        .problem,
    ).toBe('recheck');
  });

  it('keeps every refused group of a line', () => {
    const issues = lineIssues('INVALID_SELECTION', {
      items: [
        { index: 0, productId: 'latte', groupId: 'sut-secimi', reason: 'CHOICE_UNAVAILABLE' },
        { index: 0, productId: 'latte', groupId: 'ek-shot', reason: 'CHOICE_UNAVAILABLE' },
        {
          index: 3,
          productId: 'klasik-burger',
          groupId: 'pisirme-derecesi',
          reason: 'MIN_NOT_MET',
        },
      ],
    })!;
    const byLine = issuesByLine(lines, issues);
    expect(byLine[0]?.groupIds).toEqual(['sut-secimi', 'ek-shot']);
    expect(byLine[3]?.groupIds).toEqual(['pisirme-derecesi']);
    expect(byLine[1]).toBeUndefined();
  });

  it('flags the named line, lines with the same choices, or the whole product', () => {
    const selection = lineIssues('INVALID_SELECTION', {
      items: [{ index: 2, productId: 'latte', groupId: 'sut-secimi', reason: 'MIN_NOT_MET' }],
    })!;
    expect(issuesByLine(lines, selection).map((i) => i?.kind)).toEqual([
      undefined,
      undefined,
      'selection',
      undefined,
    ]);
    // One PRICE_CHANGED per product and selections, naming its first line.
    const price = lineIssues('PRICE_CHANGED', {
      items: [{ index: 0, productId: 'latte', reason: 'PRICE_CHANGED', currentUnitMinor: 24000 }],
    })!;
    expect(issuesByLine(lines, price).map((i) => i?.currentUnitMinor)).toEqual([
      24000,
      undefined,
      24000,
      undefined,
    ]);
    const unavailable = lineIssues('ITEM_UNAVAILABLE', {
      items: [{ index: 1, productId: 'latte', reason: 'ITEM_UNAVAILABLE' }],
    })!;
    expect(issuesByLine(lines, unavailable).map((i) => i?.kind)).toEqual([
      'unavailable',
      'unavailable',
      'unavailable',
      undefined,
    ]);
    // Without an index, the whole product; a server price only for lines without options.
    const old = lineIssues('PRICE_CHANGED', {
      items: [{ productId: 'latte', reason: 'PRICE_CHANGED', currentUnitMinor: 19000 }],
    })!;
    expect(issuesByLine(lines, old)).toEqual([
      { productId: 'latte', kind: 'price' },
      { productId: 'latte', kind: 'price', currentUnitMinor: 19000 },
      { productId: 'latte', kind: 'price' },
      undefined,
    ]);
    // An index naming another product is not trusted.
    expect(
      issuesByLine(
        lines,
        lineIssues('INVALID_SELECTION', { items: [{ index: 3, productId: 'latte' }] })!,
      ).map((i) => i?.kind),
    ).toEqual(['selection', 'selection', 'selection', undefined]);
  });

  it('tells what each line needs against the menu as loaded', () => {
    const [withOat, plain] = lines as [(typeof lines)[0], (typeof lines)[0]];
    expect(lineState(withOat, latte)).toEqual({ kind: 'ok' });
    expect(lineState(withOat, undefined)).toEqual({ kind: 'unavailable' });
    expect(lineState(withOat, { ...latte, available: false })).toEqual({ kind: 'unavailable' });
    // A stored choice the refreshed menu no longer sells.
    const noOat = {
      ...latte,
      optionGroups: [{ ...milk, choices: [choice('laktozsuz'), choice('yulaf', 5000, false)] }],
    };
    expect(lineState(withOat, noOat)).toEqual({ kind: 'selection', groupIds: ['sut-secimi'] });
    // A required group added after the line was made.
    const sized = {
      ...latte,
      optionGroups: [...latte.optionGroups, { ...doneness, id: 'boyut' }],
    };
    expect(lineState(withOat, sized)).toEqual({ kind: 'selection', groupIds: ['boyut'] });
    expect(lineState(plain, noOat)).toEqual({ kind: 'ok' });
    // A changed delta is a price change of that line only.
    const dearer = {
      ...latte,
      optionGroups: [{ ...milk, choices: [choice('laktozsuz'), choice('yulaf', 6000)] }],
    };
    expect(lineState(withOat, dearer)).toEqual({ kind: 'price', currentUnitMinor: 24000 });
    expect(lineState(plain, dearer)).toEqual({ kind: 'ok' });
    // A server price is never taken, with or without an amount: the menu is fetched again after
    // PRICE_CHANGED, and that menu decides (a price flag is not even stored).
    expect(lineState(withOat, dearer, { productId: 'latte', kind: 'price' })).toEqual({
      kind: 'price',
      currentUnitMinor: 24000,
    });
    expect(
      lineState(withOat, latte, { productId: 'latte', kind: 'price', currentUnitMinor: 25000 }),
    ).toEqual({ kind: 'ok' });
    // A refusal stays until the guest edits the line, even if the menu looks fine.
    expect(
      lineState(withOat, latte, {
        productId: 'latte',
        kind: 'selection',
        groupIds: ['sut-secimi', 'ek-shot'],
      }),
    ).toEqual({ kind: 'selection', groupIds: ['sut-secimi', 'ek-shot'] });
    expect(lineState(withOat, latte, { productId: 'latte', kind: 'unavailable' })).toEqual({
      kind: 'unavailable',
    });
    // choiceIds from INVALID_SELECTION are preserved on lineState so only those choices reset.
    expect(
      lineState(withOat, latte, {
        productId: 'latte',
        kind: 'selection',
        groupIds: ['sut-secimi'],
        choiceIdsByGroup: { 'sut-secimi': ['yulaf'] },
      }),
    ).toEqual({
      kind: 'selection',
      groupIds: ['sut-secimi'],
      choiceIdsByGroup: { 'sut-secimi': ['yulaf'] },
    });
  });
});

describe('menu option groups', () => {
  const menu = (items: unknown[], locale = 'tr'): ApiMenu =>
    ({
      brand: { name: 'Luwi', theme: 'luwi' },
      branch: { name: 'Ataşehir' },
      point: { label: 'Salon • Masa 12', kind: 'TABLE' },
      currency: 'TRY',
      locale,
      locales: ['tr', 'en'],
      defaultLocale: 'tr',
      ordering: { open: true },
      settings: {
        version: 'a'.repeat(32),
        payment: { methods: ['PAY_LATER'] },
        ordering: { notes: true },
      },
      sections: [{ id: 'kahve', name: locale === 'tr' ? 'Kahve' : 'Coffee', items }],
    }) as ApiMenu;
  const group = (name: string, choiceName: string, available = true) => ({
    id: 'sut-secimi',
    name,
    min: 1,
    max: 1,
    choices: [{ id: 'yulaf', name: choiceName, priceDeltaMinor: 5000, available }],
  });
  const item = (extra: Record<string, unknown>) => ({
    id: 'latte',
    name: 'Latte',
    priceMinor: 18000,
    available: true,
    ...extra,
  });

  it('maps one localised response, groups included, and keeps products without groups', () => {
    const data = toMenuData(
      menu([item({ optionGroups: [group('Milk', 'Oat milk')] }), item({ id: 'su' })], 'en'),
    );
    expect(data).toMatchObject({
      locale: 'en',
      locales: ['tr', 'en'],
      defaultLocale: 'tr',
      currency: 'TRY',
      point: 'Salon • Masa 12',
      categories: [{ id: 'kahve', name: 'Coffee' }],
    });
    expect(data.items[0]?.optionGroups).toEqual([
      {
        id: 'sut-secimi',
        name: 'Milk',
        min: 1,
        max: 1,
        choices: [{ id: 'yulaf', name: 'Oat milk', priceDeltaMinor: 5000, available: true }],
      },
    ]);
    expect(data.items[1]).toMatchObject({ available: true, optionGroups: [] });
  });

  it('rejects a menu without a usable locale list or currency code', () => {
    const good = menu([]);
    expect(isApiMenu(good)).toBe(true);
    expect(isApiMenu({ ...good, locales: 'tr' })).toBe(false);
    expect(isApiMenu({ ...good, locales: ['tr', 'not a tag'] })).toBe(false);
    expect(isApiMenu({ ...good, defaultLocale: undefined })).toBe(false);
    expect(isApiMenu({ ...good, currency: '₺' })).toBe(false);
  });

  it('does not sell a product whose groups are malformed or cannot be satisfied', () => {
    const data = toMenuData(
      menu([
        item({ optionGroups: [group('Süt', 'Yulaf', false)] }),
        item({ id: 'bozuk', optionGroups: [{ id: 'x', name: 'X', min: 2, max: 1, choices: [] }] }),
        item({ id: 'liste-degil', optionGroups: 'x' }),
      ]),
    );
    expect(data.items.map((p) => [p.id, p.available])).toEqual([
      ['latte', false],
      ['bozuk', false],
      ['liste-degil', false],
    ]);
  });
});
