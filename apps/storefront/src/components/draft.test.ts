import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../types';
import {
  REQUEST_KEY,
  attemptFor,
  bodyTooLarge,
  deltaSnapshot,
  emptyCart,
  makeItem,
  readCart,
  saveCart,
  validAttempt,
  withDraftKey,
  withNewDraftKey,
  type Cart,
  type Receipt,
} from './cart';
import { lineState } from './lineState';
import { adoptPending, readPending, savePending } from './pending';
import { SENT_TTL_MS, findSent, recordSent, sameBasket } from './sent';
import { LEASE_MS, withSubmitLock, type LockEnv } from './submitLock';

const latte: Product = {
  id: 'iced-latte',
  name: 'Buzlu Latte',
  categoryId: 'iced',
  available: true,
  priceMinor: 18000,
  optionGroups: [
    {
      id: 'sut',
      name: 'Süt',
      min: 0,
      max: 1,
      choices: [{ id: 'yulaf', name: 'Yulaf', priceDeltaMinor: 1500, available: true }],
    },
  ],
};
const oat = [{ groupId: 'sut', choiceIds: ['yulaf'] }];
const products = new Map([[latte.id, latte]]);
const now = 1_800_000_000_000;
const receipt: Receipt = {
  id: '0f0e0d0c-0b0a-4908-8706-050403020100',
  state: 'AWAITING_STAFF',
  method: 'PAY_LATER',
  currency: 'TRY',
  totalMinor: 19500,
  note: '',
  createdAt: '2026-12-14T10:00:00.000Z',
  items: [],
};

function installStorage(name: 'localStorage' | 'sessionStorage') {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  };
  vi.stubGlobal(name, store);
  return { memory, store: store as unknown as Storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('draft key', () => {
  it('is created with the first line, kept while the draft lives and dropped when it empties', () => {
    expect(withDraftKey(emptyCart())).toEqual(emptyCart());
    const draft = withDraftKey({ ...emptyCart(), items: [makeItem(latte, 1, '')] });
    expect(draft.draftKey).toMatch(REQUEST_KEY);
    const edited = withDraftKey({ ...draft, note: 'Birlikte' });
    expect(edited.draftKey).toBe(draft.draftKey);
    expect(withDraftKey({ ...draft, items: [] }).draftKey).toBeUndefined();
    // A waiting attempt keeps it, whatever the lines.
    const pending = {
      ...draft,
      items: [],
      pending: attemptFor(draft, 'PAY_LATER', 'a'.repeat(32), 'TRY'),
    };
    expect(withDraftKey(pending).draftKey).toBe(draft.draftKey);
    expect(withNewDraftKey(draft).draftKey).not.toBe(draft.draftKey);
  });

  it('is the Idempotency-Key of every attempt of the draft, with the confirmed currency', () => {
    const draft = withDraftKey({ ...emptyCart(), items: [makeItem(latte, 1, '', oat)] });
    const first = attemptFor(
      draft,
      'PAY_LATER',
      'a'.repeat(32),
      'TRY',
      deltaSnapshot(draft.items, products),
    );
    const second = attemptFor(draft, 'ONLINE', 'b'.repeat(32), 'EUR');
    expect(first.key).toBe(draft.draftKey);
    expect(second.key).toBe(draft.draftKey);
    expect(first.body.currency).toBe('TRY');
    expect(first.deltas).toEqual({ 'sut:yulaf': 1500 });
    expect(validAttempt(first)).toBe(true);
    for (const currency of [undefined, 'XXX', 'try'])
      expect(validAttempt({ ...first, body: { ...first.body, currency } })).toBe(false);
    expect(validAttempt({ ...first, deltas: { 'sut:yulaf': 1.5 } })).toBe(false);
    expect(validAttempt({ ...first, deltas: { '<b>': 1 } })).toBe(false);
  });

  it('travels with the tab storage, and a malformed one discards the stored cart', () => {
    installStorage('sessionStorage');
    const draft = withDraftKey({ ...emptyCart(), items: [makeItem(latte, 1, '')] });
    saveCart('salon-12', draft);
    expect(readCart('salon-12').draftKey).toBe(draft.draftKey);
    saveCart('salon-12', { ...draft, draftKey: 'not-a-key' });
    expect(readCart('salon-12')).toEqual(emptyCart());
  });

  it('keeps the price copy of a pending attempt when another tab adopts it', () => {
    installStorage('localStorage');
    const draft = withDraftKey({
      ...emptyCart(),
      token: 'a'.repeat(64),
      items: [makeItem(latte, 1, '', oat)],
    });
    const attempt = attemptFor(draft, 'PAY_LATER', 'a'.repeat(32), 'TRY', { 'sut:yulaf': 1500 });
    savePending('salon-12', { ...attempt, token: 'a'.repeat(64), expiresAt: now + 1000 });
    const adopted = adoptPending(emptyCart(), readPending('salon-12', now));
    expect(adopted.pending).toEqual(attempt);
  });
});

describe('body size', () => {
  it('measures the bytes sent, not the characters', () => {
    const item = makeItem(latte, 1, '');
    const body = {
      items: [item],
      note: '',
      payment: 'PAY_LATER' as const,
      policyVersion: 'a'.repeat(32),
      currency: 'TRY',
    };
    expect(bodyTooLarge(body)).toBe(false);
    const overhead = new TextEncoder().encode(JSON.stringify(body)).length;
    const room = ORDER_BODY_LIMIT_BYTES - overhead;
    // Three bytes per character: a third of the room fits exactly, one more does not.
    const exact = Math.floor(room / 3);
    expect(bodyTooLarge({ ...body, note: '€'.repeat(exact) })).toBe(false);
    expect(
      bodyTooLarge({ ...body, note: '€'.repeat(exact) + 'x'.repeat(room - exact * 3 + 1) }),
    ).toBe(true);
  });
});

describe('recorded drafts', () => {
  const draft: Cart = withDraftKey({
    ...emptyCart(),
    items: [makeItem(latte, 1, 'Az buz')],
    note: 'Birlikte',
  });
  const attempt = attemptFor(draft, 'PAY_LATER', 'a'.repeat(32), 'TRY');

  it('finds a recorded key in any spelling until it expires', () => {
    installStorage('localStorage');
    expect(findSent('salon-12', attempt.key, now)).toBeUndefined();
    recordSent('salon-12', { key: attempt.key, body: attempt.body, receipt }, now);
    expect(findSent('salon-12', attempt.key.toUpperCase(), now)?.receipt).toEqual(receipt);
    expect(findSent('bahce-3', attempt.key, now)).toBeUndefined();
    expect(findSent('salon-12', attempt.key, now + SENT_TTL_MS)).toBeUndefined();
  });

  it('keeps the last few and ignores malformed entries', () => {
    const { memory } = installStorage('localStorage');
    const keys = Array.from({ length: 7 }, () => withNewDraftKey(draft).draftKey!);
    for (const key of keys) recordSent('salon-12', { key, body: attempt.body, receipt }, now);
    expect(keys.map((key) => !!findSent('salon-12', key, now))).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    memory.set(
      'qr:sent:v1:salon-12',
      JSON.stringify([{ key: keys[6], body: {}, receipt, expiresAt: now + 1 }]),
    );
    expect(findSent('salon-12', keys[6], now)).toBeUndefined();
    memory.set('qr:sent:v1:salon-12', '{');
    expect(findSent('salon-12', keys[6], now)).toBeUndefined();
  });

  it('compares what the guest ordered, not the menu version it was confirmed against', () => {
    expect(sameBasket(attempt.body, { ...attempt.body, policyVersion: 'b'.repeat(32) })).toBe(true);
    expect(sameBasket(attempt.body, { ...attempt.body, note: 'Ayrı' })).toBe(false);
    expect(sameBasket(attempt.body, { ...attempt.body, payment: 'ONLINE' })).toBe(false);
    const [line] = attempt.body.items;
    expect(sameBasket(attempt.body, { ...attempt.body, items: [{ ...line!, quantity: 2 }] })).toBe(
      false,
    );
  });
});

describe('submit lock', () => {
  /** Two tabs sharing one storage, on a clock that only moves when someone sleeps. */
  function tabs() {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    } as unknown as Storage;
    const clock = { now: 0 };
    const env = (owner: string): LockEnv => ({
      locks: undefined,
      storage,
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
        await Promise.resolve();
      },
      owner,
    });
    return { memory, clock, env };
  }

  it('uses Web Locks when the browser has them', async () => {
    const names: string[] = [];
    const locks = {
      request: async <T>(name: string, work: () => Promise<T>) => {
        names.push(name);
        return work();
      },
    };
    const env = { ...tabs().env('a'), locks };
    expect(await withSubmitLock('salon-12', () => Promise.resolve(7), env)).toBe(7);
    expect(names).toEqual(['qr:submit:v1:salon-12']);
  });

  it('otherwise lets one tab at a time work under a lease, and releases it', async () => {
    const { memory, env } = tabs();
    const order: string[] = [];
    const work = (name: string) => async () => {
      order.push(name + ':start');
      await env(name).sleep(500);
      order.push(name + ':end');
    };
    await Promise.all([
      withSubmitLock('salon-12', work('a'), env('a')),
      withSubmitLock('salon-12', work('b'), env('b')),
    ]);
    expect(order).toHaveLength(4);
    expect(order[0]!.slice(2)).toBe('start');
    expect(order[1]).toBe(order[0]!.replace('start', 'end'));
    expect(memory.size).toBe(0);
  });

  it('waits out a lease whose holder went away', async () => {
    const { memory, clock, env } = tabs();
    memory.set('qr:submit:v1:salon-12', JSON.stringify({ owner: 'gone', until: LEASE_MS }));
    let started = -1;
    await withSubmitLock(
      'salon-12',
      () => {
        started = clock.now;
        return Promise.resolve();
      },
      env('a'),
    );
    expect(started).toBeGreaterThanOrEqual(LEASE_MS);
  });

  it('works without storage rather than refusing to send', async () => {
    const env = { ...tabs().env('a'), storage: undefined };
    expect(await withSubmitLock('salon-12', () => Promise.resolve('sent'), env)).toBe('sent');
  });
});

describe('refused notes', () => {
  it('flag a line with a note once the point stops taking notes', () => {
    const noted = makeItem(latte, 1, 'Az buz');
    expect(lineState(noted, latte, undefined, true)).toEqual({ kind: 'ok' });
    expect(lineState(noted, latte, undefined, false)).toEqual({ kind: 'note' });
    expect(lineState(makeItem(latte, 1, ''), latte, undefined, false)).toEqual({ kind: 'ok' });
    expect(lineState(noted, { ...latte, available: false }, undefined, false)).toEqual({
      kind: 'unavailable',
    });
  });
});
