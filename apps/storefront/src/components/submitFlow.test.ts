import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../types';
import {
  attemptFor,
  emptyCart,
  makeItem,
  withDraftKey,
  type Attempt,
  type Cart,
  type Receipt,
} from './cart';
import { matchPending, readPending, savePending, type StoredPending } from './pending';
import { findSent } from './sent';
import type { ShoppingAction } from './shoppingState';
import { keepAsDraft, submitAlone, submitCart, type SubmitContext } from './submitFlow';

const tea: Product = {
  id: 'tea',
  name: 'Çay',
  categoryId: 'hot',
  available: true,
  priceMinor: 5000,
  optionGroups: [],
};
const latte: Product = { ...tea, id: 'latte', name: 'Latte', priceMinor: 18000 };
const products = new Map([
  [tea.id, tea],
  [latte.id, latte],
]);
const policy = 'a'.repeat(32);
const token = 'b'.repeat(64);
const receipt: Receipt = {
  id: '0f0e0d0c-0b0a-4908-8706-050403020100',
  state: 'AWAITING_STAFF',
  method: 'PAY_LATER',
  currency: 'TRY',
  totalMinor: 5000,
  note: '',
  createdAt: '2026-12-14T10:00:00.000Z',
  items: [],
};

function installLocalStorage() {
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return memory.size;
    },
    key: (i: number) => [...memory.keys()][i] ?? null,
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  });
  return memory;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const draftOf = (product: Product): Cart =>
  withDraftKey({ ...emptyCart(), token, items: [makeItem(product, 1, '')] });

/** Another tab's attempt, stored and waiting for its answer. */
function storeOthers(product: Product): StoredPending {
  const attempt = attemptFor(draftOf(product), 'PAY_LATER', policy, 'TRY');
  const stored = { ...attempt, token, expiresAt: Date.now() + 60_000 };
  savePending('salon-12', stored);
  return stored;
}

/** A tab holding `cart`, with the network calls and lock stubbed out. */
function tab(cart: Cart, send: (attempt: Attempt) => Promise<Receipt>) {
  let current = cart;
  const actions: ShoppingAction[] = [];
  const sent: Attempt[] = [];
  const ctx: SubmitContext = {
    slot: 'salon-12',
    code: 'q'.repeat(32),
    policyVersion: policy,
    currency: 'TRY',
    products,
    latest: () => current,
    persist: (next) => {
      current = withDraftKey(next);
      return true;
    },
    dispatch: (action) => void actions.push(action),
    refreshMenu: () => Promise.resolve(true),
    api: {
      openGuest: () => Promise.resolve({ token }),
      sendOrder: (_code, _token, attempt) => {
        sent.push(attempt);
        return send(attempt);
      },
    },
    lock: {
      locks: undefined,
      storage: undefined,
      now: () => 0,
      sleep: () => Promise.resolve(),
      owner: 'tab',
      waitMs: 0,
      timeout: () => new AbortController().signal,
    },
  };
  return { ctx, actions, sent, cart: () => current };
}

describe('an attempt another tab is waiting on', () => {
  it('is adopted only by a copy of its draft or by a tab without a draft', () => {
    installLocalStorage();
    const stored = storeOthers(tea);
    const copy: Cart = { ...draftOf(latte), draftKey: stored.key.toUpperCase() };
    expect(matchPending(emptyCart(), stored)).toBe('adopt');
    expect(matchPending(copy, stored)).toBe('adopt');
    expect(matchPending(draftOf(latte), stored)).toBe('elsewhere');
    expect(matchPending(draftOf(latte), undefined)).toBe('none');
    const own = {
      ...draftOf(latte),
      pending: attemptFor(draftOf(latte), 'PAY_LATER', policy, 'TRY'),
    };
    expect(matchPending(own, stored)).toBe('own');
  });

  it('leaves another draft untouched: the guest is told and sends it once that one settles', async () => {
    installLocalStorage();
    const stored = storeOthers(tea);
    const draft = draftOf(latte);
    const b = tab(draft, () => Promise.resolve(receipt));
    await submitAlone(b.ctx, 'PAY_LATER');
    expect(b.sent).toEqual([]);
    expect(b.cart()).toBe(draft);
    expect(b.actions).toEqual([{ type: 'SUBMIT_REFUSED', problem: 'pendingElsewhere' }]);
    expect(readPending('salon-12')?.key).toBe(stored.key);

    // The other tab's order is answered: this draft goes out under its own key.
    const a = tab(draftOf(tea), () => Promise.resolve(receipt));
    a.ctx.persist({ ...a.cart(), draftKey: stored.key, pending: stored });
    await submitAlone(a.ctx, 'PAY_LATER');
    expect(readPending('salon-12')).toBeUndefined();
    await submitAlone(b.ctx, 'PAY_LATER');
    expect(b.sent.map((attempt) => attempt.key)).toEqual([draft.draftKey]);
    expect(b.sent[0]?.body.items.map((line) => line.productId)).toEqual(['latte']);
    expect(findSent('salon-12', draft.draftKey)).toBeDefined();
  });

  it('is still adopted by a fresh tab, which then replays it under its key', async () => {
    installLocalStorage();
    const stored = storeOthers(tea);
    const fresh = tab(emptyCart(), () => Promise.resolve(receipt));
    await submitAlone(fresh.ctx, 'PAY_LATER');
    expect(fresh.actions).toEqual([{ type: 'ADOPT_SHARED' }]);
    expect(fresh.cart().pending?.key).toBe(stored.key);
    await submitAlone(fresh.ctx, 'PAY_LATER');
    expect(fresh.sent.map((attempt) => attempt.key)).toEqual([stored.key]);
  });

  it('is cleared once this browser saw it recorded, without bothering the guest', async () => {
    installLocalStorage();
    const stored = storeOthers(tea);
    const a = tab(draftOf(tea), () => Promise.resolve(receipt));
    a.ctx.persist({ ...a.cart(), draftKey: stored.key, pending: stored });
    // Its tab recorded it but closed before removing the pending entry.
    const recorded = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {});
    await submitAlone(a.ctx, 'PAY_LATER');
    recorded.mockRestore();
    expect(readPending('salon-12')?.key).toBe(stored.key);
    const b = tab(draftOf(latte), () => Promise.resolve(receipt));
    await submitAlone(b.ctx, 'PAY_LATER');
    expect(b.sent).toHaveLength(1);
    expect(readPending('salon-12')).toBeUndefined();
  });
});

describe('busy flag', () => {
  it('is released and SUBMIT_END sent even when the send throws unexpectedly', async () => {
    installLocalStorage();
    const t = tab(draftOf(tea), () => Promise.reject(new TypeError('Failed to fetch')));
    const busy = { current: false };
    await submitCart(t.ctx, 'PAY_LATER', busy);
    expect(busy.current).toBe(false);
    expect(t.actions[0]).toEqual({ type: 'SUBMIT_START' });
    expect(t.actions.at(-1)).toEqual({ type: 'SUBMIT_END' });
  });
});

describe('keep as draft', () => {
  it('changes nothing while a submission is under way, so cart and state never disagree', () => {
    installLocalStorage();
    const stored = storeOthers(tea);
    const pending: Cart = { ...draftOf(tea), draftKey: stored.key, pending: stored };
    const t = tab(pending, () => Promise.resolve(receipt));
    keepAsDraft(t.ctx, 'unknown', { current: true });
    expect(t.cart()).toBe(pending);
    expect(t.actions).toEqual([]);
    expect(readPending('salon-12')?.key).toBe(stored.key);

    keepAsDraft(t.ctx, 'unknown', { current: false });
    expect(t.cart().pending).toBeUndefined();
    expect(t.cart().draftKey).not.toBe(stored.key);
    expect(t.actions).toEqual([{ type: 'KEEP_AS_DRAFT' }]);
    expect(readPending('salon-12')).toBeUndefined();
  });
});
