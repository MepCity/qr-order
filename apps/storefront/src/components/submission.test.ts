import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  IN_PROGRESS_DELAYS,
  attemptFor,
  lineKey,
  makeItem,
  readCart,
  saveCart,
  sameLine,
  sendOrder,
  type Cart,
} from './cart';
import {
  PENDING_TTL_MS,
  adoptPending,
  clearPending,
  pendingExpiry,
  readPending,
  savePending,
} from './pending';
import { MAX_RETRY_WAIT_MS, MENU_RETRIES, menuRetryDelay } from './menuRetry';
import { forgetLegacyKeys, storageSlot } from './storageSlot';
import {
  classifyFailure,
  issuesByLine,
  needsFreshMenu,
  lineIssues,
  releasePending,
  withoutPending,
} from './submission';

const latte = {
  id: 'iced-latte',
  name: 'Buzlu Latte',
  categoryId: 'iced',
  available: true,
  priceMinor: 18000,
  optionGroups: [],
};
const token = 'a'.repeat(64);
const draft: Cart = { token, items: [makeItem(latte, 2, 'Az buz')], note: 'Birlikte' };
const now = 1_800_000_000_000;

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

describe('failure classification', () => {
  const first = { retrying: false, sent: true };
  const retry = { retrying: true, sent: true };

  it('never forgets a retried attempt after 401 or a 413', () => {
    expect(classifyFailure(new ApiError(401, 'SESSION_INVALID'), retry)).toEqual({
      problem: 'lost',
      dropPending: false,
      dropToken: false,
    });
    // The body was refused unread: an earlier, unanswered try may still have been recorded.
    expect(classifyFailure(new ApiError(413, 'PAYLOAD_TOO_LARGE'), retry)).toEqual({
      problem: 'unknown',
      dropPending: false,
      dropToken: false,
    });
  });

  it('treats a reused key as sent from another tab, whether or not this tab tried before', () => {
    // The key is scoped to the visit: a round with other content under it was placed by a copy
    // of this draft, so this attempt was certainly not recorded (docs/api.md).
    for (const attempt of [first, retry])
      expect(classifyFailure(new ApiError(409, 'REQUEST_KEY_REUSED'), attempt)).toEqual({
        problem: 'alreadySent',
        dropPending: true,
        dropToken: false,
      });
  });

  it('refuses a first try that is too large, a changed currency and refused notes for good', () => {
    for (const [error, problem] of [
      [new ApiError(413, 'PAYLOAD_TOO_LARGE'), 'tooLarge'],
      [new ApiError(413, 'HTTP_413'), 'tooLarge'],
      [new ApiError(409, 'CURRENCY_CHANGED'), 'currency'],
      [new ApiError(422, 'NOTES_DISABLED'), 'notes'],
    ] as const) {
      const failure = classifyFailure(error, first);
      expect(failure).toEqual({ problem, dropPending: true, dropToken: false });
      expect(needsFreshMenu(failure)).toBe(problem !== 'tooLarge');
    }
    expect(needsFreshMenu(classifyFailure(new ApiError(409, 'POINT_CLOSED'), first))).toBe(false);
  });

  it('drops session and attempt when a first try is rejected before anything was recorded', () => {
    expect(classifyFailure(new ApiError(401, 'SESSION_INVALID'), first)).toEqual({
      problem: 'session',
      dropPending: true,
      dropToken: true,
    });
  });

  it('keeps the key for network errors and an exhausted IN_PROGRESS wait', () => {
    expect(classifyFailure(new TypeError('fetch failed'), first).problem).toBe('retry');
    expect(
      classifyFailure(new TypeError('fetch failed'), { retrying: false, sent: false }),
    ).toEqual({ problem: 'offline', dropPending: false, dropToken: false });
    expect(classifyFailure(new ApiError(409, 'IN_PROGRESS'), retry)).toMatchObject({
      problem: 'retry',
      dropPending: false,
    });
    expect(classifyFailure(new ApiError(503, 'HTTP_503'), first).dropPending).toBe(false);
  });

  it('forgets definitively rejected attempts', () => {
    expect(classifyFailure(new ApiError(409, 'POLICY_CHANGED'), retry)).toMatchObject({
      problem: 'recheck',
      dropPending: true,
    });
    expect(classifyFailure(new ApiError(409, 'POINT_CLOSED'), first).problem).toBe('closed');
    expect(classifyFailure(new ApiError(409, 'TABLE_BUSY'), first)).toEqual({
      problem: 'tableBusy',
      dropPending: true,
      dropToken: true,
    });
    expect(classifyFailure(new ApiError(409, 'ORDERING_CLOSED'), first)).toMatchObject({
      problem: 'closed',
      dropPending: true,
    });
    expect(classifyFailure(new ApiError(422, 'SPEND_LIMIT'), first).problem).toBe('limit');
    expect(classifyFailure(new ApiError(422, 'TOTAL_LIMIT'), first)).toMatchObject({
      problem: 'limit',
      dropPending: true,
    });
    // Older API versions answer TOTAL_LIMIT with 409.
    expect(classifyFailure(new ApiError(409, 'TOTAL_LIMIT'), first).problem).toBe('limit');
    expect(classifyFailure(new ApiError(400, 'INVALID_REQUEST'), first).problem).toBe('invalid');
  });

  it('marks exactly the reported lines and falls back without details', () => {
    const details = {
      items: [
        { productId: 'iced-latte', reason: 'PRICE_CHANGED', currentUnitMinor: 19000 },
        { productId: 'espresso', reason: 'ITEM_UNAVAILABLE' },
        { productId: 7 },
        null,
      ],
    };
    expect(classifyFailure(new ApiError(409, 'PRICE_CHANGED', details), first)).toEqual({
      problem: 'review',
      dropPending: true,
      dropToken: false,
      issues: [
        { productId: 'iced-latte', kind: 'price', currentUnitMinor: 19000 },
        { productId: 'espresso', kind: 'unavailable' },
      ],
    });
    expect(classifyFailure(new ApiError(409, 'ITEM_UNAVAILABLE'), first)).toMatchObject({
      problem: 'recheck',
    });
    expect(lineIssues('ITEM_UNAVAILABLE', { items: [{ productId: 'x' }] })).toEqual([
      { productId: 'x', kind: 'unavailable' },
    ]);
    expect(lineIssues('PRICE_CHANGED', { items: [{ productId: 'x' }] })).toEqual([
      { productId: 'x', kind: 'price' },
    ]);
    expect(lineIssues('PRICE_CHANGED', { items: 'x' })).toBeUndefined();
    expect(lineIssues('PRICE_CHANGED', { items: [] })).toBeUndefined();
  });

  it('parses INVALID_SELECTION choiceIds strictly and merges per-group refusals', () => {
    expect(
      lineIssues('INVALID_SELECTION', {
        items: [
          {
            index: 0,
            productId: 'iced-latte',
            groupId: 'sut-secimi',
            reason: 'CHOICE_UNAVAILABLE',
            choiceIds: ['badem', 'yulaf', 'badem'],
          },
        ],
      }),
    ).toEqual([
      {
        productId: 'iced-latte',
        kind: 'selection',
        index: 0,
        groupIds: ['sut-secimi'],
        choiceIdsByGroup: { 'sut-secimi': ['badem', 'yulaf'] },
        reason: 'CHOICE_UNAVAILABLE',
      },
    ]);

    // Absent, empty, malformed or group-less choiceIds are ignored (whole-group fallback).
    for (const bad of [
      undefined,
      [],
      'badem',
      null,
      {},
      [123],
      [''],
      ['UPPER'],
      ['-bad'],
      ['yulaf', 'BAD!'],
      ['a'.repeat(65)],
    ]) {
      const parsed = lineIssues('INVALID_SELECTION', {
        items: [
          {
            index: 0,
            productId: 'iced-latte',
            groupId: 'sut-secimi',
            reason: 'CHOICE_UNAVAILABLE',
            ...(bad === undefined ? {} : { choiceIds: bad }),
          },
        ],
      });
      expect(parsed).toEqual([
        {
          productId: 'iced-latte',
          kind: 'selection',
          index: 0,
          groupIds: ['sut-secimi'],
          reason: 'CHOICE_UNAVAILABLE',
        },
      ]);
    }
    expect(
      lineIssues('INVALID_SELECTION', {
        items: [{ index: 0, productId: 'iced-latte', choiceIds: ['badem'] }],
      }),
    ).toEqual([{ productId: 'iced-latte', kind: 'selection', index: 0 }]);

    // Merging multiple issues on the same line combines choiceIds per group, while a whole-group
    // refusal on the same group overrides choice-level entries for that group only.
    const lines = [makeItem(latte, 1, '')];
    const combined = lineIssues('INVALID_SELECTION', {
      items: [
        {
          index: 0,
          productId: 'iced-latte',
          groupId: 'ekstralar',
          reason: 'CHOICE_UNAVAILABLE',
          choiceIds: ['sogan'],
        },
        {
          index: 0,
          productId: 'iced-latte',
          groupId: 'ekstralar',
          reason: 'UNKNOWN_CHOICE',
          choiceIds: ['peynir', 'sogan'],
        },
        {
          index: 0,
          productId: 'iced-latte',
          groupId: 'sut-secimi',
          reason: 'CHOICE_UNAVAILABLE',
          choiceIds: ['badem'],
        },
        {
          index: 0,
          productId: 'iced-latte',
          groupId: 'sut-secimi',
          reason: 'MAX_EXCEEDED',
        },
      ],
    })!;
    expect(issuesByLine(lines, combined)[0]).toEqual({
      productId: 'iced-latte',
      kind: 'selection',
      index: 0,
      groupIds: ['ekstralar', 'sut-secimi'],
      choiceIdsByGroup: { ekstralar: ['sogan', 'peynir'] },
      reason: 'CHOICE_UNAVAILABLE',
    });
  });
});

describe('explicit recovery', () => {
  it('turns the unverified attempt into an editable draft without sending anything', () => {
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    const stuck: Cart = { ...emptyBag(), token, pending: attempt };
    const released = releasePending(stuck, true);
    expect(released.pending).toBeUndefined();
    expect(released.token).toBeUndefined();
    expect(released.items).toEqual(draft.items);
    expect(released.note).toBe('Birlikte');
    expect(released.method).toBe('PAY_LATER');
    expect(releasePending(stuck, false).token).toBe(token);
    expect(withoutPending(stuck)).toEqual({ ...emptyBag(), token });
  });
});

function emptyBag(): Cart {
  return { items: [], note: '' };
}

describe('IN_PROGRESS replays', () => {
  it('retries the same key with bounded backoff, then gives up', async () => {
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    const busy = () => Response.json({ statusCode: 409, message: 'IN_PROGRESS' }, { status: 409 });
    const receipt = {
      id: 'r1',
      state: 'AWAITING_STAFF',
      method: 'PAY_LATER',
      currency: 'TRY',
      items: [],
      note: '',
      totalMinor: 36000,
      createdAt: '2026-12-13T12:00:00.000Z',
    };
    const pauses: number[] = [];
    const pause = (ms: number) => {
      pauses.push(ms);
      return Promise.resolve();
    };
    const mock = vi
      .fn()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(Response.json(receipt));
    vi.stubGlobal('fetch', mock);
    expect(await sendOrder('salon-12', token, attempt, pause)).toEqual(receipt);
    expect(pauses).toEqual(IN_PROGRESS_DELAYS.slice(0, 2));
    const keys = mock.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
    expect(new Set(keys)).toEqual(new Set([attempt.key]));

    pauses.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(busy())),
    );
    await expect(sendOrder('salon-12', token, attempt, pause)).rejects.toMatchObject({
      status: 409,
      message: 'IN_PROGRESS',
    });
    expect(pauses).toEqual([...IN_PROGRESS_DELAYS]);
  });

  it('keeps status and details from error bodies, also when the body is not JSON', async () => {
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    const details = { items: [{ productId: 'iced-latte', reason: 'ITEM_UNAVAILABLE' }] };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ statusCode: 409, message: 'ITEM_UNAVAILABLE', details }, { status: 409 }),
        )
        .mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 })),
    );
    await expect(sendOrder('salon-12', token, attempt)).rejects.toMatchObject({
      status: 409,
      message: 'ITEM_UNAVAILABLE',
      details,
    });
    await expect(sendOrder('salon-12', token, attempt)).rejects.toMatchObject({
      status: 502,
      message: 'HTTP_502',
    });
  });
});

describe('pending attempt across tabs', () => {
  it('survives a new tab, scoped to the point, with the same key and token', () => {
    installStorage('localStorage');
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    const expiresAt = pendingExpiry(now, now + 60_000);
    expect(savePending('salon-12', { ...attempt, token, expiresAt })).toBe(true);
    const stored = readPending('salon-12', now);
    expect(stored).toEqual({ ...attempt, token, expiresAt });
    expect(readPending('bahce-7', now)).toBeUndefined();

    const freshTab = adoptPending({ items: [], note: '' }, stored);
    expect(freshTab.pending).toEqual(attempt);
    expect(freshTab.token).toBe(token);
    expect(freshTab.items).toEqual(attempt.body.items);
    expect(attemptFor(freshTab, 'ONLINE', '9'.repeat(32), 'TRY')).toEqual(attempt);
  });

  it("keeps the tab's own attempt and leaves another tab's newer attempt alone", () => {
    installStorage('localStorage');
    const mine = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    const other = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    savePending('salon-12', { ...other, token, expiresAt: now + 1000 });
    const own: Cart = { ...draft, pending: mine };
    expect(adoptPending(own, readPending('salon-12', now))).toBe(own);
    clearPending('salon-12', mine.key);
    expect(readPending('salon-12', now)?.key).toBe(other.key);
    clearPending('salon-12', other.key);
    expect(readPending('salon-12', now)).toBeUndefined();
  });

  it('expires within the session lifetime and rejects malformed entries', () => {
    const memory = installStorage('localStorage');
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    expect(pendingExpiry(now)).toBe(now + PENDING_TTL_MS);
    expect(pendingExpiry(now, now + 5)).toBe(now + 5);
    expect(pendingExpiry(now, now + PENDING_TTL_MS * 2)).toBe(now + PENDING_TTL_MS);

    savePending('salon-12', { ...attempt, token, expiresAt: now + 10 });
    expect(readPending('salon-12', now + 10)).toBeUndefined();
    expect(memory.size).toBe(0);

    const valid = { ...attempt, token, expiresAt: now + 1000 };
    const broken = [
      '{',
      'null',
      JSON.stringify({ ...valid, expiresAt: now + PENDING_TTL_MS + 1 }),
      JSON.stringify({ ...valid, token: 'short' }),
      JSON.stringify({ ...valid, key: 'not-a-uuid' }),
      JSON.stringify({ ...valid, body: { ...valid.body, items: [] } }),
      JSON.stringify({ ...valid, body: { ...valid.body, payment: 'CASH' } }),
      JSON.stringify({ ...valid, body: { ...valid.body, items: [{ productId: 'x' }] } }),
      JSON.stringify({ ...valid, body: { ...valid.body, policyVersion: 1 } }),
      // A line in the shape stored before options existed (no selections).
      JSON.stringify({
        ...valid,
        body: { ...valid.body, items: valid.body.items.map(({ selections: _s, ...old }) => old) },
      }),
      JSON.stringify({
        ...valid,
        body: {
          ...valid.body,
          items: valid.body.items.map((i) => ({ ...i, selections: [{ groupId: 'Süt' }] })),
        },
      }),
    ];
    for (const text of broken) {
      memory.set('qr:pending:v5:salon-12', text);
      expect(readPending('salon-12', now)).toBeUndefined();
      expect(memory.size).toBe(0);
    }
    vi.stubGlobal('localStorage', undefined);
    expect(savePending('salon-12', valid)).toBe(false);
    expect(readPending('salon-12', now)).toBeUndefined();
  });

  it('rejects a tab cart whose pending attempt is malformed', () => {
    const memory = installStorage('sessionStorage');
    memory.set(
      'qr:cart:v5:salon-12',
      JSON.stringify({ ...draft, pending: { key: 'x', body: { items: [] } } }),
    );
    expect(readCart('salon-12')).toEqual({ items: [], note: '' });
  });

  it('stores nothing without a storage slot (no Web Crypto)', () => {
    const local = installStorage('localStorage');
    const session = installStorage('sessionStorage');
    const attempt = attemptFor(draft, 'PAY_LATER', '1'.repeat(32), 'TRY');
    expect(savePending(null, { ...attempt, token, expiresAt: now + 1000 })).toBe(false);
    expect(saveCart(null, draft)).toBe(false);
    expect(readCart(null)).toEqual({ items: [], note: '' });
    expect(readPending(null, now)).toBeUndefined();
    expect(local.size + session.size).toBe(0);
  });
});

describe('storage slot', () => {
  const qr = 'AbCdEfGhIjKlMnOpQrStUv';
  it('is a stable SHA-256 prefix that does not contain the QR token', async () => {
    const slot = await storageSlot(qr);
    expect(slot).toMatch(/^[a-f0-9]{32}$/);
    expect(await storageSlot(qr)).toBe(slot);
    expect(await storageSlot(qr.replace('A', 'B'))).not.toBe(slot);
    expect(slot).not.toContain(qr.toLowerCase());
  });

  it('removes entries under old keys (token-bearing or without selections), nothing else', () => {
    const local = installStorage('localStorage');
    const session = installStorage('sessionStorage');
    const asStorage = (memory: Map<string, string>) => () =>
      ({
        get length() {
          return memory.size;
        },
        key: (i: number) => [...memory.keys()][i] ?? null,
        removeItem: (key: string) => memory.delete(key),
      }) as unknown as Storage;
    local.set('qr:pending:v2:' + qr, '{}');
    local.set('qr:pending:v3:abc', '{}');
    local.set('qr:pending:v4:abc', '{}');
    local.set('qr:pending:v5:abc', '{}');
    local.set('qr:sent:v1:abc', '[]');
    local.set('qr:sent:v2:abc', '[]');
    session.set('qr:cart:v2:' + qr, '{}');
    session.set('qr:cart:v3:abc', '{}');
    session.set('qr:cart:v4:abc', '{}');
    session.set('qr:cart:v5:abc', '{}');
    session.set('menu-language', 'en');
    forgetLegacyKeys([asStorage(local), asStorage(session)]);
    expect([...local.keys(), ...session.keys()]).toEqual([
      'qr:pending:v5:abc',
      'qr:sent:v2:abc',
      'qr:cart:v5:abc',
      'menu-language',
    ]);
  });
});

describe('rate limiting', () => {
  it('keeps the attempt and asks the guest to retry later on 429', () => {
    const limited = new ApiError(429, 'RATE_LIMITED');
    expect(classifyFailure(limited, { retrying: false, sent: true })).toEqual({
      problem: 'busy',
      dropPending: false,
      dropToken: false,
    });
    expect(classifyFailure(limited, { retrying: true, sent: true }).problem).toBe('busy');
  });

  it('retries the menu a bounded number of times, honouring Retry-After with a cap', () => {
    const none = () => 0;
    expect(menuRetryDelay('2', 0, none)).toBe(2000);
    expect(menuRetryDelay('600', 1, none)).toBe(MAX_RETRY_WAIT_MS);
    expect(menuRetryDelay(null, 0, none)).toBe(1000);
    expect(menuRetryDelay('soon', 1, none)).toBe(2000);
    expect(menuRetryDelay('1', MENU_RETRIES, none)).toBeUndefined();
    const jittered = menuRetryDelay('1', 0, () => 0.99) ?? 0;
    expect(jittered).toBeGreaterThan(1000);
    expect(jittered).toBeLessThan(1600);
  });
});

describe('basket line identity', () => {
  it('is stable across edits and distinct between equal lines', () => {
    const a = makeItem(latte, 1, '');
    const b = makeItem(latte, 1, '');
    expect(lineKey(a)).not.toBe(lineKey(b));
    const edited = sameLine(a, { ...a, quantity: 2 });
    expect(lineKey(edited)).toBe(lineKey(a));
    expect(JSON.stringify(edited)).not.toContain('line-');
  });
});
