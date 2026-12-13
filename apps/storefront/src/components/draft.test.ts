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
import { SENT_TTL_MS, basketDigest, findSent, purgeSent, recordSent, sameBasket } from './sent';
import { LEASE_MS, LOCK_WAIT_MS, withSubmitLock, type LockEnv } from './submitLock';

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
    get length() {
      return memory.size;
    },
    key: (i: number) => [...memory.keys()][i] ?? null,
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
  const slotOf = (point: string) => 'qr:sent:v2:' + point;

  it('finds a recorded key in any spelling until it expires', () => {
    installStorage('localStorage');
    expect(findSent('salon-12', attempt.key, now)).toBeUndefined();
    recordSent('salon-12', { key: attempt.key, body: attempt.body, receipt }, now);
    expect(findSent('salon-12', attempt.key.toUpperCase(), now)?.receipt).toEqual(receipt);
    expect(findSent('bahce-3', attempt.key, now)).toBeUndefined();
    expect(findSent('salon-12', attempt.key, now + SENT_TTL_MS)).toBeUndefined();
  });

  it('keeps a digest of the order, not the order itself', () => {
    const { memory } = installStorage('localStorage');
    recordSent('salon-12', { key: attempt.key, body: attempt.body, receipt }, now);
    const stored = memory.get(slotOf('salon-12')) ?? '';
    expect(stored).not.toContain('Az buz');
    expect(stored).not.toContain('Birlikte');
    expect(stored).not.toContain('"items":[{"productId"');
    const [entry] = JSON.parse(stored) as Record<string, unknown>[];
    expect(Object.keys(entry ?? {}).sort()).toEqual(['digest', 'expiresAt', 'key', 'receipt']);
    expect(entry?.digest).toBe(basketDigest(attempt.key, attempt.body));
  });

  it('lives no longer than the guest session it was recorded in', () => {
    installStorage('localStorage');
    const entry = { key: attempt.key, body: attempt.body, receipt };
    recordSent('salon-12', { ...entry, sessionExpiresAt: now + 1000 }, now);
    expect(findSent('salon-12', attempt.key, now + 999)).toBeDefined();
    expect(findSent('salon-12', attempt.key, now + 1000)).toBeUndefined();
    // An expired session records nothing.
    recordSent('bahce-3', { ...entry, sessionExpiresAt: now }, now);
    expect(findSent('bahce-3', attempt.key, now)).toBeUndefined();
  });

  it('deletes expired and unreadable entries of every point at start and on every write', () => {
    const { memory } = installStorage('localStorage');
    const entry = { key: attempt.key, body: attempt.body, receipt };
    recordSent('salon-12', entry, now);
    recordSent('bahce-3', { ...entry, sessionExpiresAt: now + 10 }, now);
    memory.set('qr:sent:v1:salon-12', JSON.stringify([{ key: attempt.key, body: attempt.body }]));
    memory.set(slotOf('oda-204'), '{');
    memory.set('menu-language', 'en');
    purgeSent(now + 10);
    expect([...memory.keys()].sort()).toEqual(['menu-language', slotOf('salon-12')]);
    // Recording elsewhere later also drops what expired meanwhile.
    recordSent('oda-204', entry, now + SENT_TTL_MS);
    expect([...memory.keys()].sort()).toEqual(['menu-language', slotOf('oda-204')].sort());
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
    const good = { key: keys[6], digest: 'a'.repeat(64), receipt, expiresAt: now + 1 };
    for (const bad of [
      { ...good, digest: 'not-a-digest' },
      { ...good, key: 'not-a-key' },
      { ...good, receipt: { ...receipt, method: 'CASH' } },
      { ...good, expiresAt: now + SENT_TTL_MS + 1 },
      { key: keys[6], body: attempt.body, receipt, expiresAt: now + 1 },
    ]) {
      memory.set(slotOf('salon-12'), JSON.stringify([bad]));
      expect(findSent('salon-12', keys[6], now)).toBeUndefined();
    }
    memory.set(slotOf('salon-12'), JSON.stringify([good]));
    expect(findSent('salon-12', keys[6], now)?.digest).toBe(good.digest);
    memory.set(slotOf('salon-12'), '{');
    expect(findSent('salon-12', keys[6], now)).toBeUndefined();
  });

  it('compares what the guest ordered, not the menu version it was confirmed against', () => {
    const entry = { key: attempt.key, digest: basketDigest(attempt.key, attempt.body) };
    expect(sameBasket(entry, attempt.body)).toBe(true);
    expect(sameBasket(entry, { ...attempt.body, policyVersion: 'b'.repeat(32) })).toBe(true);
    expect(sameBasket(entry, { ...attempt.body, note: 'Ayrı' })).toBe(false);
    expect(sameBasket(entry, { ...attempt.body, payment: 'ONLINE' })).toBe(false);
    expect(sameBasket(entry, { ...attempt.body, currency: 'EUR' })).toBe(false);
    const [line] = attempt.body.items;
    expect(sameBasket(entry, { ...attempt.body, items: [{ ...line!, quantity: 2 }] })).toBe(false);
    // The digest belongs to its key.
    expect(sameBasket({ ...entry, key: withNewDraftKey(draft).draftKey! }, attempt.body)).toBe(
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
      waitMs: LOCK_WAIT_MS,
      timeout: () => new AbortController().signal,
    });
    return { memory, clock, env };
  }

  /** A Web Locks stand-in whose lock another tab holds until `release` (if ever). */
  function heldLocks() {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const requests: { name: string; signal: AbortSignal }[] = [];
    const locks = {
      request: <T>(name: string, options: { signal: AbortSignal }, work: () => Promise<T>) => {
        requests.push({ name, signal: options.signal });
        return new Promise<T>((resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
          void held.then(() => work().then(resolve, reject));
        });
      },
    };
    return { locks, requests, release: () => release() };
  }

  it('uses Web Locks when the browser has them, with a bounded wait', async () => {
    const names: string[] = [];
    const locks = {
      request: async <T>(
        name: string,
        _options: { signal: AbortSignal },
        work: () => Promise<T>,
      ) => {
        names.push(name);
        return work();
      },
    };
    const env = { ...tabs().env('a'), locks };
    expect(await withSubmitLock('salon-12', () => Promise.resolve(7), env)).toBe(7);
    expect(names).toEqual(['qr:submit:v1:salon-12']);
  });

  it('goes ahead without the lock when another tab holds it too long (frozen tab)', async () => {
    const { locks, requests } = heldLocks();
    const timer = new AbortController();
    const waits: number[] = [];
    const env = {
      ...tabs().env('a'),
      locks,
      timeout: (ms: number) => {
        waits.push(ms);
        return timer.signal;
      },
    };
    let runs = 0;
    const result = withSubmitLock(
      'salon-12',
      () => {
        runs++;
        return Promise.resolve('sent');
      },
      env,
    );
    await Promise.resolve();
    expect(runs).toBe(0);
    timer.abort();
    expect(await result).toBe('sent');
    expect(runs).toBe(1);
    expect(waits).toEqual([LOCK_WAIT_MS]);
    expect(requests[0]?.signal).toBe(timer.signal);
  });

  it('runs the work once, and passes its own error on, when the lock comes in time', async () => {
    const { locks, release } = heldLocks();
    const timer = new AbortController();
    const env = { ...tabs().env('a'), locks, timeout: () => timer.signal };
    let runs = 0;
    const failing = withSubmitLock(
      'salon-12',
      () => {
        runs++;
        return Promise.reject(new Error('refused'));
      },
      env,
    );
    release();
    await expect(failing).rejects.toThrow('refused');
    timer.abort();
    expect(runs).toBe(1);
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

  it('gives up on a lease that is kept alive too long and goes ahead', async () => {
    const { memory, clock, env } = tabs();
    // Another tab keeps renewing its lease and never finishes.
    const renewing = {
      getItem: () => JSON.stringify({ owner: 'busy', until: clock.now + LEASE_MS }),
    };
    const storage = { ...renewing, setItem: () => {}, removeItem: () => {} } as unknown as Storage;
    let started = -1;
    await withSubmitLock(
      'salon-12',
      () => {
        started = clock.now;
        return Promise.resolve();
      },
      { ...env('a'), storage },
    );
    expect(started).toBeGreaterThanOrEqual(LOCK_WAIT_MS);
    expect(started).toBeLessThan(LOCK_WAIT_MS + 1000);
    expect(memory.size).toBe(0);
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
