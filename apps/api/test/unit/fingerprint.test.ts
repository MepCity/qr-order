import { describe, expect, it } from 'vitest';
import {
  CURRENT_FINGERPRINT,
  FINGERPRINT_VERSIONS,
  UnknownFingerprintVersion,
  fingerprint,
  sameRequest,
} from '../../src/fingerprint.js';
import { basket, type Basket } from '../../src/requests.js';

const parsed = (raw: unknown) => basket.parse(raw);
const body = {
  payment: 'PAY_LATER',
  policyVersion: 'a'.repeat(32),
  currency: 'TRY',
  note: 'Birlikte gelsin',
  items: [{ productId: 'iced-latte', expectedUnitMinor: 18000, quantity: 2, note: 'Az buzlu' }],
};

/**
 * The output of every fingerprint version for `body`. Rounds keep the fingerprint they were
 * written with and replays are compared under that version, so a version may never change or
 * disappear while its rounds can still be replayed: when adding v5, add its line here and keep
 * v4's (docs/api.md, İstek anahtarı).
 */
const PINNED: Record<string, string> = {
  v4: 'v4:90a4c88e4292bbe5dfbcafa553d50fd6311905d733a41b4c6f8838ba341847d9',
};

describe('fingerprint versions', () => {
  it('keeps every version ever written, unchanged', () => {
    expect([...FINGERPRINT_VERSIONS].sort()).toEqual(Object.keys(PINNED).sort());
    for (const version of FINGERPRINT_VERSIONS)
      expect(fingerprint(parsed(body), version)).toBe(PINNED[version]);
  });

  it('writes new rounds with the current version', () => {
    expect(CURRENT_FINGERPRINT).toBe('v4');
    expect(fingerprint(parsed(body))).toBe(fingerprint(parsed(body), CURRENT_FINGERPRINT));
  });

  it('compares a replay under the version stored with the round', () => {
    const stored = PINNED.v4!;
    expect(sameRequest(stored, parsed(body))).toBe(true);
    expect(sameRequest(stored, parsed({ ...body, note: 'Ayrı gelsin' }))).toBe(false);
  });

  it.each(['v3:' + 'a'.repeat(64), 'v9:' + 'a'.repeat(64), 'a'.repeat(64), ':abc', '', 'v4'])(
    'refuses to guess for an unknown stored version %j: neither the same nor another order',
    (stored) => {
      expect(() => sameRequest(stored, parsed(body))).toThrow(UnknownFingerprintVersion);
    },
  );
});

describe('fingerprint', () => {
  it('is versioned and deterministic', () => {
    const a = fingerprint(parsed(body));
    expect(a).toMatch(/^v4:[a-f0-9]{64}$/);
    expect(fingerprint(parsed(structuredClone(body)))).toBe(a);
  });

  it('ignores key order', () => {
    const reordered = {
      items: [{ note: 'Az buzlu', quantity: 2, expectedUnitMinor: 18000, productId: 'iced-latte' }],
      note: 'Birlikte gelsin',
      policyVersion: 'a'.repeat(32),
      currency: 'TRY',
      payment: 'PAY_LATER',
    };
    expect(fingerprint(parsed(reordered))).toBe(fingerprint(parsed(body)));
  });

  it('treats notes that normalise to the same text as equal', () => {
    const noisy = {
      ...body,
      note: '  Birlikte gelsin\r\n',
      items: [{ ...body.items[0], note: 'Az buzlu ' }],
    };
    expect(fingerprint(parsed(noisy))).toBe(fingerprint(parsed(body)));
    const direct: Basket = { ...parsed(body), note: ' Birlikte gelsin ' };
    expect(fingerprint(direct)).toBe(fingerprint(parsed(body)));
  });

  it('treats an omitted note like an empty one', () => {
    const { note: _omitted, ...withoutNote } = body;
    expect(fingerprint(parsed(withoutNote))).toBe(fingerprint(parsed({ ...body, note: '' })));
  });

  it('does not depend on fields outside the canonical list', () => {
    const extended = { ...parsed(body), futureField: 'default' } as Basket;
    expect(fingerprint(extended)).toBe(fingerprint(parsed(body)));
  });

  it.each([
    ['payment', { payment: 'ONLINE' }],
    ['policy version', { policyVersion: 'b'.repeat(32) }],
    ['currency', { currency: 'EUR' }],
    ['round note', { note: 'Ayrı gelsin' }],
    ['quantity', { items: [{ ...body.items[0], quantity: 3 }] }],
    ['price', { items: [{ ...body.items[0], expectedUnitMinor: 19000 }] }],
    ['product', { items: [{ ...body.items[0], productId: 'latte' }] }],
    ['line note', { items: [{ ...body.items[0], note: 'Buzsuz' }] }],
    ['line count', { items: [body.items[0], body.items[0]] }],
    [
      'selection',
      { items: [{ ...body.items[0], selections: [{ groupId: 'g', choiceIds: ['a'] }] }] },
    ],
  ])('changes when the %s changes', (_name, change) => {
    expect(fingerprint(parsed({ ...body, ...change }))).not.toBe(fingerprint(parsed(body)));
  });

  it('keeps line order significant', () => {
    const a = { productId: 'a-1', expectedUnitMinor: 100, quantity: 1 };
    const b = { productId: 'b-1', expectedUnitMinor: 100, quantity: 1 };
    expect(fingerprint(parsed({ ...body, items: [a, b] }))).not.toBe(
      fingerprint(parsed({ ...body, items: [b, a] })),
    );
  });

  it('ignores the order of selections and treats omitted selections like an empty list', () => {
    const line = body.items[0];
    const a = {
      ...body,
      items: [
        {
          ...line,
          selections: [
            { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
            { groupId: 'cikarilacak-malzeme', choiceIds: ['sogan', 'tursu'] },
          ],
        },
      ],
    };
    const b = {
      ...body,
      items: [
        {
          ...line,
          selections: [
            { groupId: 'cikarilacak-malzeme', choiceIds: ['tursu', 'sogan'] },
            { groupId: 'sut-secimi', choiceIds: ['yulaf'] },
          ],
        },
      ],
    };
    expect(fingerprint(parsed(a))).toBe(fingerprint(parsed(b)));
    expect(fingerprint(parsed({ ...body, items: [{ ...line, selections: [] }] }))).toBe(
      fingerprint(parsed(body)),
    );
    // An entry without a choice validates like an absent one, so it fingerprints alike too.
    expect(
      fingerprint(
        parsed({
          ...body,
          items: [{ ...line, selections: [{ groupId: 'sut-secimi', choiceIds: [] }] }],
        }),
      ),
    ).toBe(fingerprint(parsed(body)));
  });

  it('tells different selections of the same product apart', () => {
    const line = body.items[0];
    const oat = { ...line, selections: [{ groupId: 'sut-secimi', choiceIds: ['yulaf'] }] };
    const soy = { ...line, selections: [{ groupId: 'sut-secimi', choiceIds: ['soya'] }] };
    expect(fingerprint(parsed({ ...body, items: [oat] }))).not.toBe(
      fingerprint(parsed({ ...body, items: [soy] })),
    );
    expect(fingerprint(parsed({ ...body, items: [oat, soy] }))).not.toBe(
      fingerprint(parsed({ ...body, items: [soy, oat] })),
    );
  });
});
