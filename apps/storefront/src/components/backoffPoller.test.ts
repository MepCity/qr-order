import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackoffPoller, nextBackoffMs } from './backoffPoller';

afterEach(() => {
  vi.useRealTimers();
});

describe('BackoffPoller', () => {
  it('backs off 1, 2, 4, 8, 10, 10 s, forwards ETag, fires timeout, and stops on done', async () => {
    vi.useFakeTimers();
    expect([0, 1, 2, 3, 4, 5].map((s) => nextBackoffMs(s))).toEqual([
      1000, 2000, 4000, 8000, 10000, 10000,
    ]);

    const seenEtags: (string | null)[] = [];
    const seenData: string[] = [];
    let timedOut = 0;
    let call = 0;

    const poller = new BackoffPoller<{ state: string }>({
      fetch: (etag) => {
        seenEtags.push(etag);
        call += 1;
        if (call === 2) return Promise.resolve({ notModified: true });
        if (call < 5) {
          return Promise.resolve({
            notModified: false,
            etag: `v${call}`,
            data: { state: 'PENDING' },
          });
        }
        return Promise.resolve({
          notModified: false,
          etag: `v${call}`,
          data: { state: 'CAPTURED' },
        });
      },
      onData: (d) => seenData.push(d.state),
      isDone: (d) => d.state === 'CAPTURED',
      timeoutMs: 10_000,
      onTimeout: () => {
        timedOut += 1;
      },
      now: () => Date.now(),
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(0); // call 1 (t=0)
    expect(call).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000); // call 2 (t=1s, 304)
    expect(call).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000); // call 3 (t=3s)
    expect(call).toBe(3);
    await vi.advanceTimersByTimeAsync(4_000); // call 4 (t=7s)
    expect(call).toBe(4);
    expect(timedOut).toBe(0);
    await vi.advanceTimersByTimeAsync(8_000); // call 5 (t=15s >= 10s, CAPTURED)
    expect(call).toBe(5);
    expect(timedOut).toBe(1);
    expect(seenEtags).toEqual([null, 'v1', 'v1', 'v3', 'v4']);
    expect(seenData).toEqual(['PENDING', 'PENDING', 'PENDING', 'CAPTURED']);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(call).toBe(5);
    poller.dispose();
  });

  it('with steadyMs polls every second at first, then backs off from 1 s', async () => {
    vi.useFakeTimers();
    const calledAt: number[] = [];
    const startedAt = Date.now();
    const poller = new BackoffPoller<{ state: string }>({
      fetch: () => {
        calledAt.push(Date.now() - startedAt);
        return Promise.resolve({ notModified: true });
      },
      onData: () => undefined,
      isDone: () => false,
      steadyMs: 10_000,
      timeoutMs: 10_000,
      onTimeout: () => undefined,
      now: () => Date.now(),
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);
    poller.dispose();
    // Every second until 10 s, then 1, 2, 4, 8 s apart again.
    expect(calledAt).toEqual([
      0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000, 10_000, 11_000, 13_000,
      17_000, 25_000,
    ]);
  });
});
