import { describe, expect, it } from 'vitest';
import {
  OPTION_LIMITS,
  SELECTION_ISSUE_REASONS,
  applyChoiceOverride,
  canonicalSelections,
  isOrderable,
  offeredGroups,
  unsatisfiedGroups,
  validateSelections,
  type MenuOptionChoice,
  type MenuOptionGroup,
} from '../src/index.js';

const choice = (id: string, priceDeltaMinor = 0, available = true): MenuOptionChoice => ({
  id,
  name: { tr: id },
  priceDeltaMinor,
  available,
  productId: null,
  station: null,
});
const group = (
  id: string,
  min: number,
  max: number,
  choices: MenuOptionChoice[],
): MenuOptionGroup => ({ id, name: { tr: id }, min, max, choices });

const milk = group('sut', 1, 1, [
  choice('tam'),
  choice('yulaf', 2500),
  choice('badem', 2500, false),
]);
const shot = group('shot', 0, 2, [choice('tek', 4000), choice('cift', 6000)]);
const remove = group('cikar', 0, 3, [choice('sogan'), choice('tursu'), choice('domates')]);
const latte = [milk, shot, remove];

describe('option limits', () => {
  it('are kept in one place', () => {
    expect(OPTION_LIMITS).toEqual({
      maxGroupsPerProduct: 10,
      maxChoicesPerGroup: 30,
      maxSelectionsPerLine: 20,
    });
    expect(Object.isFrozen(OPTION_LIMITS)).toBe(true);
  });
});

describe('validateSelections', () => {
  it('accepts a complete selection and adds its deltas', () => {
    const result = validateSelections(latte, [
      { groupId: 'shot', choiceIds: ['cift', 'tek'] },
      { groupId: 'sut', choiceIds: ['yulaf'] },
    ]);
    expect(result).toMatchObject({ ok: true, deltaMinor: 12500 });
    // Group order, then choice order, whatever order the guest sent.
    if (result.ok)
      expect(result.selected.map((s) => s.group.id + '/' + s.choice.id)).toEqual([
        'sut/yulaf',
        'shot/tek',
        'shot/cift',
      ]);
  });

  it('accepts no selection for a product without groups or with optional groups only', () => {
    expect(validateSelections([], [])).toEqual({ ok: true, selected: [], deltaMinor: 0 });
    expect(validateSelections([shot, remove], [])).toEqual({
      ok: true,
      selected: [],
      deltaMinor: 0,
    });
    expect(validateSelections([shot], [{ groupId: 'shot', choiceIds: [] }])).toMatchObject({
      ok: true,
      deltaMinor: 0,
    });
  });

  it.each([
    [
      'UNKNOWN_GROUP',
      [
        { groupId: 'sut', choiceIds: ['tam'] },
        { groupId: 'yok', choiceIds: ['x'] },
      ],
    ],
    ['UNKNOWN_CHOICE', [{ groupId: 'sut', choiceIds: ['keci'] }]],
    ['DUPLICATE', [{ groupId: 'sut', choiceIds: ['tam', 'tam'] }]],
    [
      'DUPLICATE',
      [
        { groupId: 'sut', choiceIds: ['tam'] },
        { groupId: 'sut', choiceIds: ['yulaf'] },
      ],
    ],
    ['MIN_NOT_MET', []],
    ['MIN_NOT_MET', [{ groupId: 'sut', choiceIds: [] }]],
    ['MIN_NOT_MET', [{ groupId: 'yok', choiceIds: [] }]],
    ['MAX_EXCEEDED', [{ groupId: 'sut', choiceIds: ['tam', 'yulaf'] }]],
    ['CHOICE_UNAVAILABLE', [{ groupId: 'sut', choiceIds: ['badem'] }]],
  ] as const)('reports %s', (reason, selections) => {
    const result = validateSelections(latte, selections);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((i) => i.reason)).toEqual([reason]);
  });

  it('ignores entries without a choice, as if they were absent', () => {
    const withEmpty = validateSelections(latte, [
      { groupId: 'sut', choiceIds: [] },
      { groupId: 'sut', choiceIds: ['tam'] },
      { groupId: 'yok', choiceIds: [] },
    ]);
    expect(withEmpty).toEqual(validateSelections(latte, [{ groupId: 'sut', choiceIds: ['tam'] }]));
    expect(withEmpty.ok).toBe(true);
  });

  it('names the group of every issue and covers every documented reason', () => {
    const result = validateSelections(latte, [{ groupId: 'yok', choiceIds: ['x'] }]);
    expect(result).toEqual({
      ok: false,
      issues: [
        { reason: 'UNKNOWN_GROUP', groupId: 'yok' },
        { reason: 'MIN_NOT_MET', groupId: 'sut' },
      ],
    });
    expect(SELECTION_ISSUE_REASONS).toEqual([
      'UNKNOWN_GROUP',
      'UNKNOWN_CHOICE',
      'DUPLICATE',
      'MIN_NOT_MET',
      'MAX_EXCEEDED',
      'CHOICE_UNAVAILABLE',
    ]);
  });

  it('lists each distinct problem once, in input order, without a redundant MIN_NOT_MET', () => {
    const result = validateSelections(latte, [
      { groupId: 'cikar', choiceIds: ['sogan', 'sogan', 'sogan', 'tursu', 'domates', 'marul'] },
      { groupId: 'sut', choiceIds: ['badem'] },
    ]);
    expect(result).toEqual({
      ok: false,
      issues: [
        { reason: 'DUPLICATE', groupId: 'cikar' },
        { reason: 'UNKNOWN_CHOICE', groupId: 'cikar', choiceIds: ['marul'] },
        { reason: 'MAX_EXCEEDED', groupId: 'cikar' },
        { reason: 'CHOICE_UNAVAILABLE', groupId: 'sut', choiceIds: ['badem'] },
      ],
    });
  });

  it('treats ids of another product or tenant as unknown', () => {
    const result = validateSelections([shot], [{ groupId: 'sut', choiceIds: ['yulaf'] }]);
    expect(result).toEqual({ ok: false, issues: [{ reason: 'UNKNOWN_GROUP', groupId: 'sut' }] });
  });

  it('carries distinct choiceIds in input order for unknown and unavailable choices', () => {
    expect(validateSelections(latte, [{ groupId: 'sut', choiceIds: ['keci'] }])).toEqual({
      ok: false,
      issues: [{ reason: 'UNKNOWN_CHOICE', groupId: 'sut', choiceIds: ['keci'] }],
    });
    expect(validateSelections(latte, [{ groupId: 'sut', choiceIds: ['badem'] }])).toEqual({
      ok: false,
      issues: [{ reason: 'CHOICE_UNAVAILABLE', groupId: 'sut', choiceIds: ['badem'] }],
    });

    const extras = group('ek', 0, 3, [choice('a'), choice('b', 0, false), choice('c', 0, false)]);
    const unavailInput = [{ groupId: 'ek', choiceIds: ['c', 'b', 'c'] }];
    expect(validateSelections([extras], unavailInput)).toEqual({
      ok: false,
      issues: [
        { reason: 'CHOICE_UNAVAILABLE', groupId: 'ek', choiceIds: ['c', 'b'] },
        { reason: 'DUPLICATE', groupId: 'ek' },
      ],
    });
    const unknownInput = [{ groupId: 'ek', choiceIds: ['z', 'y', 'z'] }];
    expect(validateSelections([extras], unknownInput)).toEqual({
      ok: false,
      issues: [
        { reason: 'UNKNOWN_CHOICE', groupId: 'ek', choiceIds: ['z', 'y'] },
        { reason: 'DUPLICATE', groupId: 'ek' },
      ],
    });
  });

  it.each([
    [
      'UNKNOWN_GROUP',
      [
        { groupId: 'sut', choiceIds: ['tam'] },
        { groupId: 'yok', choiceIds: ['x'] },
      ],
    ],
    ['DUPLICATE', [{ groupId: 'sut', choiceIds: ['tam', 'tam'] }]],
    [
      'DUPLICATE',
      [
        { groupId: 'sut', choiceIds: ['tam'] },
        { groupId: 'sut', choiceIds: ['yulaf'] },
      ],
    ],
    ['MIN_NOT_MET', []],
    ['MAX_EXCEEDED', [{ groupId: 'sut', choiceIds: ['tam', 'yulaf'] }]],
  ] as const)('omits choiceIds for %s', (reason, selections) => {
    const result = validateSelections(latte, selections);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.reason).toBe(reason);
      expect(result.issues[0]).not.toHaveProperty('choiceIds');
    }
  });
});

describe('isOrderable and offeredGroups', () => {
  it('needs enough choices on sale in every required group', () => {
    expect(isOrderable([])).toBe(true);
    expect(isOrderable(latte)).toBe(true);
    const soldOut = group('sut', 1, 1, [choice('tam', 0, false)]);
    expect(isOrderable([soldOut, shot])).toBe(false);
    const two = group('iki', 2, 2, [choice('a'), choice('b', 0, false), choice('c', 0, false)]);
    expect(isOrderable([two])).toBe(false);
    expect(isOrderable([group('bos', 0, 1, [])])).toBe(true);
  });

  it('names the groups that keep a product from being orderable, in order', () => {
    const soldOut = group('sut', 1, 1, [choice('tam', 0, false)]);
    const two = group('iki', 2, 2, [choice('a'), choice('b', 0, false)]);
    expect(unsatisfiedGroups(latte)).toEqual([]);
    expect(unsatisfiedGroups([two, shot, soldOut]).map((g) => g.id)).toEqual(['iki', 'sut']);
    for (const groups of [[], latte, [soldOut, shot], [two]])
      expect(isOrderable(groups)).toBe(unsatisfiedGroups(groups).length === 0);
  });

  it('drops optional groups without choices and keeps required ones', () => {
    const empty = group('bos', 0, 1, []);
    const required = group('zorunlu', 1, 1, []);
    expect(offeredGroups([empty, shot, required]).map((g) => g.id)).toEqual(['shot', 'zorunlu']);
    expect(isOrderable(offeredGroups([empty, required]))).toBe(false);
  });
});

describe('applyChoiceOverride', () => {
  it('overrides price and availability field by field', () => {
    const base = { priceDeltaMinor: 2500, available: true };
    expect(applyChoiceOverride(base)).toEqual(base);
    expect(applyChoiceOverride(base, { priceDeltaMinor: 3000, available: null })).toEqual({
      priceDeltaMinor: 3000,
      available: true,
    });
    expect(applyChoiceOverride(base, { available: false })).toEqual({
      priceDeltaMinor: 2500,
      available: false,
    });
    expect(
      applyChoiceOverride({ priceDeltaMinor: 0, available: false }, { available: true }),
    ).toEqual({ priceDeltaMinor: 0, available: true });
    expect(applyChoiceOverride(base, { priceDeltaMinor: 0 }).priceDeltaMinor).toBe(0);
  });
});

describe('canonicalSelections', () => {
  it('ignores the order of groups and of choices', () => {
    const a = canonicalSelections([
      { groupId: 'sut', choiceIds: ['yulaf'] },
      { groupId: 'cikar', choiceIds: ['tursu', 'sogan'] },
    ]);
    const b = canonicalSelections([
      { groupId: 'cikar', choiceIds: ['sogan', 'tursu'] },
      { groupId: 'sut', choiceIds: ['yulaf'] },
    ]);
    expect(a).toEqual(b);
    expect(a).toEqual([
      ['cikar', ['sogan', 'tursu']],
      ['sut', ['yulaf']],
    ]);
  });

  it('keeps inputs apart that validate differently', () => {
    const merged = canonicalSelections([{ groupId: 'g', choiceIds: ['a', 'b'] }]);
    const split = canonicalSelections([
      { groupId: 'g', choiceIds: ['b'] },
      { groupId: 'g', choiceIds: ['a'] },
    ]);
    expect(split).toEqual([
      ['g', ['a']],
      ['g', ['b']],
    ]);
    expect(split).not.toEqual(merged);
    expect(canonicalSelections([{ groupId: 'g', choiceIds: ['a', 'a'] }])).toEqual([
      ['g', ['a', 'a']],
    ]);
    // An empty entry is the same as no entry, for validation and for the canonical form.
    expect(canonicalSelections([{ groupId: 'g', choiceIds: [] }])).toEqual(canonicalSelections([]));
    expect(
      canonicalSelections([
        { groupId: 'g', choiceIds: [] },
        { groupId: 'g', choiceIds: ['a'] },
      ]),
    ).toEqual(canonicalSelections([{ groupId: 'g', choiceIds: ['a'] }]));
  });

  it('does not change its input', () => {
    const input = [{ groupId: 'g', choiceIds: ['b', 'a'] }];
    canonicalSelections(input);
    expect(input).toEqual([{ groupId: 'g', choiceIds: ['b', 'a'] }]);
  });
});
