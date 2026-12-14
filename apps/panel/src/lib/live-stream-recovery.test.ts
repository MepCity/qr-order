import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApiError } from './errors';
import { LIVE_TIMINGS, reconnectDelayMs, streamLimitRetryMs } from './live-stream';
import { LiveStreamController } from './live-stream-controller';
import type { StreamFactory, StreamHandlers } from './sse-transport';

function fakeStream() {
  const connections: { url: string; lastEventId: string | null; handlers: StreamHandlers }[] = [];
  const factory: StreamFactory = (url, lastEventId, handlers) => {
    connections.push({ url, lastEventId, handlers });
    return { close: () => {} };
  };
  return { connections, factory };
}

/** A view read the test answers by hand. */
function manualReads() {
  const pending: { resolve: (seq: number) => void; reject: (e: unknown) => void }[] = [];
  return {
    pending,
    fetchView: () =>
      new Promise<{ seq: number }>((resolve, reject) =>
        pending.push({ resolve: (seq) => resolve({ seq }), reject }),
      ),
  };
}

const base = { onData: () => {}, onStateChange: () => {}, onUnauthorized: () => {} };

describe('reconnect backoff', () => {
  it('uses full jitter below an exponential ceiling capped at 30 s', () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const ceiling = Math.min(30_000, 1_000 * 2 ** attempt);
      expect(reconnectDelayMs(attempt, () => 0)).toBe(0);
      expect(reconnectDelayMs(attempt, () => 0.9999)).toBeLessThan(ceiling);
      expect(reconnectDelayMs(attempt, () => 1)).toBeLessThan(ceiling);
      let sum = 0;
      for (let i = 0; i < 400; i++) {
        const d = reconnectDelayMs(attempt);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThan(ceiling);
        sum += d;
      }
      // Spread over the whole range, not bunched at the ceiling (mean ≈ ceiling / 2).
      expect(sum / 400).toBeGreaterThan(ceiling * 0.35);
      expect(sum / 400).toBeLessThan(ceiling * 0.65);
    }
    expect(reconnectDelayMs(50, () => 0.5)).toBe(15_000);
  });

  it('retries the stream after STREAM_LIMIT at Retry-After (or 60 s) plus jitter', () => {
    expect(streamLimitRetryMs(undefined, () => 0)).toBe(LIVE_TIMINGS.streamLimitRetryMs);
    expect(streamLimitRetryMs(5, () => 0)).toBe(5_000);
    expect(streamLimitRetryMs(5, () => 0.9999)).toBeLessThan(5_000 + 15_000);
  });
});

describe('LiveStreamController recovery', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('retries a failed first read with backoff and opens the stream once a read succeeds', async () => {
    const { connections, factory } = fakeStream();
    const reads = manualReads();
    const errors: unknown[] = [];
    const ctrl = new LiveStreamController({
      ...base,
      branchId: 'b1',
      fetchView: reads.fetchView,
      onLoadError: (e) => errors.push(e),
      streamFactory: factory,
      random: () => 0.5,
    });
    void ctrl.start();
    reads.pending[0]?.reject(new AdminApiError(502, 'REQUEST_FAILED'));
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveLength(1);
    expect(connections).toHaveLength(0);
    // Attempt 0: half of 1 s; attempt 1: half of 2 s.
    await vi.advanceTimersByTimeAsync(499);
    expect(reads.pending).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.pending).toHaveLength(2);
    reads.pending[1]?.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(999);
    expect(reads.pending).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.pending).toHaveLength(3);
    reads.pending[2]?.resolve(41);
    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(1);
    expect(connections[0]?.lastEventId).toBe('41');
    connections[0]?.handlers.onOpen();
    expect(ctrl.getState().mode).toBe('live');
    ctrl.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([401, 403, 404])('does not retry a first read answered %i', async (status) => {
    const { connections, factory } = fakeStream();
    let reads = 0;
    const ctrl = new LiveStreamController({
      ...base,
      branchId: 'b1',
      fetchView: () => {
        reads++;
        return Promise.reject(new AdminApiError(status, 'NOT_FOUND'));
      },
      onLoadError: () => {},
      streamFactory: factory,
    });
    await ctrl.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads).toBe(1);
    expect(connections).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    ctrl.dispose();
  });

  it('leaves STREAM_LIMIT polling for the stream after Retry-After plus jitter', async () => {
    const { connections, factory } = fakeStream();
    let fetches = 0;
    const ctrl = new LiveStreamController({
      ...base,
      branchId: 'b1',
      fetchView: () => Promise.resolve({ seq: ++fetches }),
      onLoadError: () => {},
      streamFactory: factory,
      random: () => 0,
    });
    await ctrl.start();
    connections[0]?.handlers.onHttpError(new AdminApiError(429, 'STREAM_LIMIT', undefined, 20));
    expect(ctrl.getState().mode).toBe('polling');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetches).toBe(2);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(connections).toHaveLength(2);
    // Still full: back to polling, tried again later (no Retry-After: 60 s).
    connections[1]?.handlers.onHttpError(new AdminApiError(429, 'STREAM_LIMIT'));
    expect(ctrl.getState().mode).toBe('polling');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(connections).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(3);
    connections[2]?.handlers.onOpen();
    expect(ctrl.getState()).toMatchObject({ mode: 'live', pollingReason: null });
    const before = fetches;
    // Polling stopped: no 15 s reads any more (within the 45 s silence window).
    await vi.advanceTimersByTimeAsync(40_000);
    expect(fetches).toBe(before);
    ctrl.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a refetch queued behind a read that ends while hidden, and runs it when visible', async () => {
    const { connections, factory } = fakeStream();
    const reads = manualReads();
    const ctrl = new LiveStreamController({
      ...base,
      branchId: 'b1',
      fetchView: reads.fetchView,
      onLoadError: () => {},
      streamFactory: factory,
    });
    void ctrl.start();
    reads.pending[0]?.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    connections[0]?.handlers.onOpen();
    void ctrl.reload();
    expect(reads.pending).toHaveLength(2);
    // A change arrives while that read runs: queued behind it.
    connections[0]?.handlers.onEvent({ event: 'changed', id: '2', data: '{"kind":"TICKET"}' });
    await vi.advanceTimersByTimeAsync(LIVE_TIMINGS.coalesceMs);
    expect(reads.pending).toHaveLength(2);
    // The tab hides before the read ends; nothing runs while hidden.
    ctrl.setHidden(true);
    reads.pending[1]?.resolve(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads.pending).toHaveLength(2);
    ctrl.setHidden(false);
    expect(reads.pending).toHaveLength(3);
    ctrl.dispose();
  });

  it('a coalesced refetch due while hidden runs when the tab shows again', async () => {
    const { connections, factory } = fakeStream();
    let fetches = 0;
    const ctrl = new LiveStreamController({
      ...base,
      branchId: 'b1',
      fetchView: () => Promise.resolve({ seq: ++fetches }),
      onLoadError: () => {},
      streamFactory: factory,
    });
    await ctrl.start();
    connections[0]?.handlers.onOpen();
    connections[0]?.handlers.onEvent({ event: 'changed', id: '5', data: '{"kind":"ROUND"}' });
    ctrl.setHidden(true);
    await vi.advanceTimersByTimeAsync(LIVE_TIMINGS.coalesceMs);
    expect(fetches).toBe(1);
    ctrl.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetches).toBe(2);
    ctrl.dispose();
  });
});
