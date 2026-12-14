import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseConfig } from '../../src/config.js';
import { ApiError } from '../../src/errors.js';
import {
  DEFAULT_MAX_STREAMS_PER_SESSION,
  DEFAULT_MAX_STREAMS_PER_TENANT,
  DEFAULT_MAX_STREAMS_TOTAL,
  FeedHub,
  type StreamSubscriber,
} from '../../src/admin/feed-hub.js';
import { FeedListener, type ListenClient } from '../../src/admin/feed-listener.js';
import { parseItemNo, parseSeq } from '../../src/admin/operations-validation.js';
import { StreamGate, StreamGateCancelled } from '../../src/admin/stream-gate.js';
import { matchesIfNoneMatch } from '../../src/guest-operations.js';

const dbConfig: DatabaseConfig = {
  url: 'postgresql://qr_staff:x@127.0.0.1:5432/qr_demo',
  poolMax: 2,
  connectionTimeoutMs: 1000,
  statementTimeoutMs: 5000,
  lockTimeoutMs: 2000,
  idleInTransactionTimeoutMs: 15000,
};

function makeSub(branchId: string, sessionId: string, tenantId: string, userId = 'u-' + sessionId) {
  const wakes: boolean[] = [];
  let checks = 0;
  let closed = false;
  const sub: StreamSubscriber = {
    branchId,
    sessionId,
    userId,
    tenantId,
    wake: (fromNotify) => wakes.push(fromNotify),
    revalidate: () => {
      checks += 1;
    },
    close: () => {
      closed = true;
    },
  };
  return { sub, wakes, checks: () => checks, isClosed: () => closed };
}

class FakeListenClient extends EventEmitter implements ListenClient {
  readonly queries: string[] = [];
  ended = false;
  /** Set to make connect() wait for `settle`. */
  hold = false;
  failConnect = false;
  private release: ((ok: boolean) => void) | null = null;

  connect(): Promise<void> {
    if (this.failConnect) return Promise.reject(new Error('connection refused'));
    if (!this.hold) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.release = (ok) => (ok ? resolve() : reject(new Error('connect timeout')));
    });
  }

  settle(ok: boolean) {
    this.release?.(ok);
  }

  query(sql: string): Promise<void> {
    this.queries.push(sql);
    return Promise.resolve();
  }

  end(): Promise<void> {
    this.ended = true;
    return Promise.resolve();
  }
}

const LISTENS = ['LISTEN qr_feed', 'LISTEN qr_staff_session'];
const BRANCH = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('FeedHub', () => {
  it('enforces per-session and per-tenant limits and cleans up maps on unregister', () => {
    const hub = new FeedHub({ maxPerSession: 2, maxPerTenant: 3, wakeDebounceMs: 0 });
    const a1 = makeSub('b1', 's1', 't1');
    const a2 = makeSub('b1', 's1', 't1');
    const a3 = makeSub('b1', 's1', 't1');
    const b1 = makeSub('b1', 's2', 't1');
    const b2 = makeSub('b1', 's2', 't1');

    const u1 = hub.register(a1.sub);
    const u2 = hub.register(a2.sub);
    expect(() => hub.register(a3.sub)).toThrow(ApiError);
    try {
      hub.register(a3.sub);
    } catch (error) {
      expect(error).toMatchObject({ status: 429, code: 'STREAM_LIMIT' });
    }
    const u3 = hub.register(b1.sub);
    expect(() => hub.register(b2.sub)).toThrow(ApiError);

    hub.wakeBranch('b1');
    expect(a1.wakes).toEqual([true]);
    expect(b1.wakes).toEqual([true]);

    // Idempotent unregister frees every map entry.
    u1();
    u1();
    u2();
    u3();
    expect(hub.stats()).toEqual({ total: 0, branches: 0, sessions: 0, tenants: 0 });
  });

  it('defaults to 4 per session, 50 per tenant and 500 per process, all per process', () => {
    expect([
      DEFAULT_MAX_STREAMS_PER_SESSION,
      DEFAULT_MAX_STREAMS_PER_TENANT,
      DEFAULT_MAX_STREAMS_TOTAL,
    ]).toEqual([4, 50, 500]);
    const hub = new FeedHub({ maxTotal: 3 });
    for (let i = 0; i < 3; i++) hub.register(makeSub('b', 's' + i, 't' + i).sub);
    expect(() => hub.register(makeSub('b', 'other', 'other').sub)).toThrow(
      expect.objectContaining({ status: 429, code: 'STREAM_LIMIT' }),
    );
  });

  it('coalesces a burst of notifications for one branch into one wake per stream', () => {
    const hub = new FeedHub({ wakeDebounceMs: 150 });
    const a = makeSub('b1', 's1', 't1');
    const other = makeSub('b2', 's2', 't1');
    hub.register(a.sub);
    hub.register(other.sub);
    for (let i = 0; i < 20; i++) hub.wakeBranch('b1');
    hub.wakeBranch('unknown');
    expect(a.wakes).toEqual([]);
    vi.advanceTimersByTime(150);
    expect(a.wakes).toEqual([true]);
    expect(other.wakes).toEqual([]);
    hub.wakeBranch('b1');
    vi.advanceTimersByTime(150);
    expect(a.wakes).toEqual([true, true]);
  });

  it('spreads the wake of every stream after a reconnect over the jitter window', () => {
    let n = 0;
    const hub = new FeedHub({ wakeAllJitterMs: 1000, random: () => [0.1, 0.5, 0.9][n++ % 3]! });
    const subs = [0, 1, 2].map((i) => makeSub('b' + i, 's' + i, 't'));
    for (const s of subs) hub.register(s.sub);
    hub.wakeAll();
    vi.advanceTimersByTime(99);
    expect(subs.map((s) => s.wakes.length)).toEqual([0, 0, 0]);
    vi.advanceTimersByTime(1);
    expect(subs.map((s) => s.wakes.length)).toEqual([1, 0, 0]);
    vi.advanceTimersByTime(400);
    expect(subs.map((s) => s.wakes.length)).toEqual([1, 1, 0]);
    vi.advanceTimersByTime(400);
    expect(subs.map((s) => s.wakes)).toEqual([[false], [false], [false]]);
  });

  it('asks the streams of a changed session or user, and only those, to check now', () => {
    const hub = new FeedHub();
    const mine = makeSub('b1', 's1', 't1', 'u1');
    const mineToo = makeSub('b2', 's2', 't2', 'u1');
    const other = makeSub('b1', 's3', 't1', 'u2');
    for (const s of [mine, mineToo, other]) hub.register(s.sub);
    hub.sessionChanged('s1');
    expect([mine.checks(), mineToo.checks(), other.checks()]).toEqual([1, 0, 0]);
    hub.userChanged('u1');
    expect([mine.checks(), mineToo.checks(), other.checks()]).toEqual([2, 1, 0]);
  });

  it('closes all active subscribers and pending wakes on closeAll', () => {
    const hub = new FeedHub();
    const a = makeSub('b1', 's1', 't1');
    const b = makeSub('b2', 's2', 't2');
    hub.register(a.sub);
    hub.register(b.sub);
    hub.wakeBranch('b1');
    hub.wakeAll();
    hub.closeAll();
    vi.advanceTimersByTime(5000);
    expect(a.isClosed()).toBe(true);
    expect(b.isClosed()).toBe(true);
    expect(a.wakes).toEqual([]);
  });
});

describe('StreamGate', () => {
  it('runs at most `concurrency` reads at once, first in first out, and passes errors on', async () => {
    const gate = new StreamGate(2);
    const order: number[] = [];
    let running = 0;
    let peak = 0;
    const job = (i: number) =>
      gate.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push(i);
        running -= 1;
        if (i === 3) throw new Error('boom');
        return i;
      });
    const all = Promise.allSettled([0, 1, 2, 3, 4, 5].map(job));
    expect(gate.stats()).toMatchObject({ active: 2, waiting: 4 });
    await vi.advanceTimersByTimeAsync(100);
    const results = await all;
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(results[3]).toMatchObject({ status: 'rejected' });
    expect(gate.stats()).toEqual({
      active: 0,
      waiting: 0,
      peak: 2,
      runs: 6,
      refused: 0,
      cancelled: 0,
    });
    expect(() => new StreamGate(0)).toThrow(RangeError);
    expect(() => new StreamGate(1, -1)).toThrow(RangeError);
    // By default as many reads may wait as the process holds streams.
    expect(new StreamGate().maxWaiting).toBe(DEFAULT_MAX_STREAMS_TOTAL);
  });

  it('takes a waiting read off the queue when its signal fires, without running it', async () => {
    const gate = new StreamGate(1);
    let release: () => void = () => undefined;
    const first = gate.run(() => new Promise<void>((resolve) => (release = resolve)));
    const ran: string[] = [];
    const gone = new AbortController();
    const waiting = gate.run(() => {
      ran.push('cancelled one');
      return Promise.resolve();
    }, gone.signal);
    const next = gate.run(() => {
      ran.push('next');
      return Promise.resolve();
    });
    expect(gate.stats()).toMatchObject({ active: 1, waiting: 2 });
    gone.abort();
    await expect(waiting).rejects.toBeInstanceOf(StreamGateCancelled);
    expect(gate.stats()).toMatchObject({ active: 1, waiting: 1, cancelled: 1 });
    release();
    await first;
    await next;
    expect(ran).toEqual(['next']);
    expect(gate.stats()).toMatchObject({ active: 0, waiting: 0, runs: 2 });
    // A signal that already fired never queues.
    await expect(gate.run(() => Promise.resolve(1), gone.signal)).rejects.toBeInstanceOf(
      StreamGateCancelled,
    );
    // Aborting after the read got its slot changes nothing.
    const late = new AbortController();
    const done = gate.run(() => Promise.resolve('ran'), late.signal);
    late.abort();
    await expect(done).resolves.toBe('ran');
  });

  it('refuses a read beyond the queue bound with 429 STREAM_LIMIT instead of queueing it', async () => {
    const gate = new StreamGate(1, 2);
    let release: () => void = () => undefined;
    const busy = gate.run(() => new Promise<void>((resolve) => (release = resolve)));
    const queued = [gate.run(() => Promise.resolve(1)), gate.run(() => Promise.resolve(2))];
    const refused = gate.run(() => Promise.resolve(3));
    await expect(refused).rejects.toMatchObject({ status: 429, code: 'STREAM_LIMIT' });
    expect(gate.stats()).toMatchObject({ waiting: 2, refused: 1 });
    release();
    await busy;
    await expect(Promise.all(queued)).resolves.toEqual([1, 2]);
    // Room again once the queue drained.
    await expect(gate.run(() => Promise.resolve(4))).resolves.toBe(4);
  });
});

describe('FeedListener', () => {
  const listener = (
    hub: FeedHub,
    clients: FakeListenClient[],
    setup = (_c: FakeListenClient, _i: number) => {},
  ) =>
    new FeedListener(dbConfig, hub, () => undefined, {
      baseBackoffMs: 50,
      maxBackoffMs: 200,
      createClient: () => {
        const client = new FakeListenClient();
        setup(client, clients.length);
        clients.push(client);
        return client;
      },
    });

  it('listens on both channels, routes valid payloads, and wakes all streams on reconnect', async () => {
    const hub = new FeedHub({ wakeDebounceMs: 0, wakeAllJitterMs: 0 });
    const sub = makeSub(BRANCH, SESSION, 't1', USER);
    hub.register(sub.sub);
    const clients: FakeListenClient[] = [];
    // The second connection fails once, so the third (after a longer backoff) succeeds.
    const l = listener(hub, clients, (c, i) => (c.failConnect = i === 1));

    l.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(clients).toHaveLength(1);
    expect(clients[0]?.queries).toEqual(LISTENS);
    expect(l.currentState).toBe('listening');
    // Initial connect wakes already-registered subscribers.
    expect(sub.wakes).toEqual([false]);

    clients[0]?.emit('notification', { channel: 'qr_feed', payload: BRANCH.toUpperCase() });
    clients[0]?.emit('notification', { channel: 'qr_feed', payload: 'not-a-uuid' });
    clients[0]?.emit('notification', { channel: 'other', payload: BRANCH });
    expect(sub.wakes).toEqual([false, true]);
    clients[0]?.emit('notification', {
      channel: 'qr_staff_session',
      payload: 'session:' + SESSION,
    });
    clients[0]?.emit('notification', { channel: 'qr_staff_session', payload: 'user:' + USER });
    clients[0]?.emit('notification', { channel: 'qr_staff_session', payload: 'tenant:' + USER });
    clients[0]?.emit('notification', { channel: 'qr_staff_session', payload: SESSION });
    clients[0]?.emit('notification', { channel: 'qr_feed', payload: 'session:' + SESSION });
    expect(sub.checks()).toBe(2);

    // Drop: attempt waits 50 ms (fails), then 100 ms (succeeds and wakes all).
    clients[0]?.emit('error', new Error('reset'));
    expect(l.currentState).toBe('waiting');
    expect(clients[0]?.ended).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(clients).toHaveLength(3);
    expect(clients[2]?.queries).toEqual(LISTENS);
    // The wake of every stream after the reconnect is a (here zero-length) jitter timer.
    await vi.advanceTimersByTimeAsync(1);
    expect(sub.wakes).toEqual([false, true, false]);

    await l.onModuleDestroy();
    expect(clients[2]?.ended).toBe(true);
    expect(l.currentState).toBe('stopped');
  });

  it('recovers when the connection is lost during connect and that attempt then fails late', async () => {
    const hub = new FeedHub({ wakeAllJitterMs: 0 });
    const clients: FakeListenClient[] = [];
    const l = listener(hub, clients, (c, i) => (c.hold = i === 0));
    l.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(l.currentState).toBe('connecting');
    // The socket errors while connect() is still pending; the backoff timer fires before the
    // pending connect() settles; then it fails. The old listener stayed dead here.
    clients[0]?.emit('error', new Error('socket hang up'));
    expect(l.currentState).toBe('waiting');
    await vi.advanceTimersByTimeAsync(50);
    expect(clients).toHaveLength(2);
    clients[0]?.settle(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(l.currentState).toBe('listening');
    expect(clients[1]?.queries).toEqual(LISTENS);
    // A late error from the retired client is swallowed, never an unhandled 'error' event.
    expect(() => clients[0]?.emit('error', new Error('late'))).not.toThrow();
    // A superseded connect() that succeeds late changes nothing either.
    clients[0]?.settle(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(clients[0]?.queries).toEqual([]);
    await l.onModuleDestroy();
  });

  it('backs off exponentially up to the cap on repeated loss, and resets after a success', async () => {
    const hub = new FeedHub();
    const clients: FakeListenClient[] = [];
    const l = listener(hub, clients, (c, i) => (c.failConnect = i >= 1 && i <= 4));
    l.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    clients[0]?.emit('end');
    const times: number[] = [];
    const start = Date.now();
    while (clients.length < 6) {
      const before = clients.length;
      await vi.advanceTimersByTimeAsync(10);
      if (clients.length > before) times.push(Date.now() - start);
    }
    // 50, +100, +200, +200 (cap), +200: attempts 1–4 fail, attempt 5 listens.
    expect(times).toEqual([50, 150, 350, 550, 750]);
    expect(l.currentState).toBe('listening');
    clients[5]?.emit('end');
    await vi.advanceTimersByTimeAsync(50);
    expect(clients).toHaveLength(7);
    await l.onModuleDestroy();
  });

  it('stops for good when shut down during the backoff', async () => {
    const hub = new FeedHub();
    const clients: FakeListenClient[] = [];
    const l = listener(hub, clients);
    l.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    clients[0]?.emit('end');
    expect(l.currentState).toBe('waiting');
    await l.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(clients).toHaveLength(1);
    expect(l.currentState).toBe('stopped');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('operations validation helpers', () => {
  it('validates item numbers and non-negative 64-bit feed sequences', () => {
    expect(parseItemNo('1')).toBe(1);
    expect(parseItemNo('42')).toBe(42);
    for (const bad of ['0', '-1', '1.5', 'abc', '2147483648']) {
      expect(() => parseItemNo(bad)).toThrow(ApiError);
    }
    expect(parseSeq('0', 'after')).toBe(0n);
    expect(parseSeq('9223372036854775807', 'Last-Event-ID')).toBe(9223372036854775807n);
    for (const bad of ['-1', '01', 'abc', '9223372036854775808']) {
      expect(() => parseSeq(bad, 'after')).toThrow(ApiError);
    }
  });

  it('matches strong, weak, list and wildcard If-None-Match headers', () => {
    expect(matchesIfNoneMatch('"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('W/"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other", W/"abc"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('*', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"def"', '"abc"')).toBe(false);
    expect(matchesIfNoneMatch(undefined, '"abc"')).toBe(false);
  });
});
