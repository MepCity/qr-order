import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedPageDto } from '../../src/admin/boards.service.js';
import { FeedHub } from '../../src/admin/feed-hub.js';
import {
  FeedSubscription,
  type ReadPage,
  type SubscriptionTimings,
} from '../../src/admin/feed-subscription.js';
import { ApiError } from '../../src/errors.js';

class FakeResponse extends EventEmitter {
  statusCode = 0;
  readonly headers = new Map<string, string>();
  readonly chunks: string[] = [];
  writableEnded = false;
  destroyed = false;
  setHeader(name: string, value: string) {
    this.headers.set(name.toLowerCase(), value);
  }
  flushHeaders() {}
  write(chunk: string) {
    this.chunks.push(chunk);
    return true;
  }
  end() {
    this.writableEnded = true;
  }
  destroy() {
    this.destroyed = true;
  }
}

const timings = (over: Partial<SubscriptionTimings> = {}): SubscriptionTimings => ({
  heartbeatMs: 20_000,
  fallbackPollMs: 15_000,
  revalidateMs: 60_000,
  revalidateGraceMs: 10_000,
  maxQueueChunks: 16,
  maxQueueBytes: 16 * 1024,
  now: () => Date.now(),
  ...over,
});

const empty = (seq: number): FeedPageDto => ({ seq, reset: false, more: false, events: [] });

function open(read: ReadPage, t = timings(), hub = new FeedHub()) {
  const req = new EventEmitter() as unknown as IncomingMessage;
  const res = new FakeResponse();
  const sub = new FeedSubscription(
    req,
    res as unknown as ServerResponse,
    {
      branchId: 'b1',
      sessionId: 's1',
      userId: 'u1',
      tenantId: 't1',
      cursor: 7n,
      firstPage: null,
    },
    read,
    t,
    () => undefined,
  );
  sub.start(hub);
  return { res, hub, sub };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('FeedSubscription', () => {
  it('checks the session at most revalidateMs after the last good read, quiet or not', async () => {
    const reads: number[] = [];
    const start = Date.now();
    // The fallback poll is out of the way here: only the revalidation reads.
    const { res, sub } = open(
      (cursor) => {
        reads.push(Date.now() - start);
        return Promise.resolve(empty(Number(cursor)));
      },
      timings({ fallbackPollMs: 10_000_000 }),
    );
    expect(res.headers.get('cache-control')).toBe('no-store, no-transform');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(reads).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toEqual([60_000]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toEqual([60_000, 120_000, 180_000]);
    expect(res.writableEnded).toBe(false);
    sub.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('moves the next check on after any read, a woken one included', async () => {
    const reads: number[] = [];
    const start = Date.now();
    const hub = new FeedHub({ wakeDebounceMs: 0 });
    const { sub } = open(
      () => {
        reads.push(Date.now() - start);
        return Promise.resolve(empty(7));
      },
      timings({ fallbackPollMs: 10_000_000 }),
      hub,
    );
    await vi.advanceTimersByTimeAsync(40_000);
    hub.wakeBranch('b1');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(reads).toEqual([40_000]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toEqual([40_000, 100_000]);
    sub.close();
  });

  it('closes when the session check answers 401 or 403, at once when asked to check', async () => {
    let answer: ApiError | null = null;
    const hub = new FeedHub();
    const { res } = open(
      () => (answer ? Promise.reject(answer) : Promise.resolve(empty(7))),
      timings(),
      hub,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    answer = new ApiError(401, 'SESSION_INVALID');
    hub.sessionChanged('s1');
    await vi.advanceTimersByTimeAsync(0);
    expect(res.writableEnded).toBe(true);
    expect(hub.stats().total).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes when no check completes within revalidateMs + grace (a stuck gate or database)', async () => {
    const pending: (() => void)[] = [];
    const { res, hub } = open(
      () => new Promise<FeedPageDto>((resolve) => pending.push(() => resolve(empty(7)))),
      timings({ fallbackPollMs: 10_000_000 }),
    );
    await vi.advanceTimersByTimeAsync(69_999);
    expect(pending).toHaveLength(1);
    expect(res.writableEnded).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(res.writableEnded).toBe(true);
    expect(hub.stats().total).toBe(0);
    // The read finishing late sends nothing on the closed stream.
    const written = res.chunks.length;
    pending[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(res.chunks).toHaveLength(written);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts the signal of a read still waiting when the stream closes', async () => {
    const signals: AbortSignal[] = [];
    const { res, sub } = open(
      (_cursor, signal) => {
        signals.push(signal);
        return new Promise<FeedPageDto>(() => undefined);
      },
      timings({ fallbackPollMs: 10_000_000, revalidateMs: 1_000 }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    sub.close();
    expect(signals[0]?.aborted).toBe(true);
    expect(res.writableEnded).toBe(true);
  });

  it('keeps a stream open through a failed read that is not about the session', async () => {
    let fail = true;
    const { res, sub } = open(
      () => (fail ? Promise.reject(new Error('timeout')) : Promise.resolve(empty(7))),
      timings({ fallbackPollMs: 10_000_000, revalidateMs: 1_000, revalidateGraceMs: 500 }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(res.writableEnded).toBe(false);
    // Still not validated at revalidateMs + grace: closed, whatever the cause.
    await vi.advanceTimersByTimeAsync(500);
    expect(res.writableEnded).toBe(true);
    fail = false;
    sub.close();
  });
});
