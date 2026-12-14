import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './cart';
import type { GuestRoundDto, RoundsFetchResult } from './guestApi';
import {
  ROUND_POLL_INTERVALS,
  RoundPoller,
  isWithdrawableState,
  nextPollDelayMs,
} from './roundPolling';

function makeRound(overrides: Partial<GuestRoundDto> = {}): GuestRoundDto {
  return {
    id: 'r1',
    number: 1,
    state: 'AWAITING_STAFF',
    status: 'PENDING',
    paymentMethod: 'PAY_LATER',
    currency: 'TRY',
    totalMinor: 18000,
    voidedMinor: 0,
    createdAt: '2026-12-14T10:00:00.000Z',
    reason: null,
    lines: [],
    ...overrides,
  };
}

describe('guest round polling policy', () => {
  it('computes 10 s active, 30 s -> 60 s idle backoff, and stops when finished or hidden', () => {
    expect(
      nextPollDelayMs({ hasToken: true, hidden: false, rounds: [makeRound()], idleStep: 0 }),
    ).toBe(ROUND_POLL_INTERVALS.activeMs);
    expect(nextPollDelayMs({ hasToken: true, hidden: false, rounds: [], idleStep: 0 })).toBe(
      30_000,
    );
    expect(nextPollDelayMs({ hasToken: true, hidden: false, rounds: [], idleStep: 1 })).toBe(
      60_000,
    );
    expect(nextPollDelayMs({ hasToken: true, hidden: false, rounds: [], idleStep: 2 })).toBeNull();
    expect(
      nextPollDelayMs({
        hasToken: true,
        hidden: false,
        rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
        idleStep: 0,
      }),
    ).toBeNull();
    expect(
      nextPollDelayMs({ hasToken: true, hidden: true, rounds: [makeRound()], idleStep: 0 }),
    ).toBeNull();
    expect(
      nextPollDelayMs({ hasToken: false, hidden: false, rounds: [makeRound()], idleStep: 0 }),
    ).toBeNull();
    expect(isWithdrawableState('AWAITING_STAFF')).toBe(true);
    expect(isWithdrawableState('ACCEPTED')).toBe(false);
  });
});

describe('RoundPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls with ETag/304 every 10 s while active, pauses when hidden, and stops when served', async () => {
    const etags: (string | null)[] = [];
    const responses: RoundsFetchResult[] = [
      { notModified: false, etag: '"e1"', rounds: [makeRound({ status: 'PREPARING' })] },
      { notModified: true },
      {
        notModified: false,
        etag: '"e2"',
        rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
      },
    ];
    const updates: number[] = [];
    const poller = new RoundPoller({
      fetchRounds: (etag) => {
        etags.push(etag);
        return Promise.resolve(responses.shift() ?? { notModified: true });
      },
      onRounds: (rounds) => updates.push(rounds.length),
      onSessionEnded: () => {},
    });

    poller.start();
    await Promise.resolve();
    expect(etags).toEqual([null]);
    expect(updates).toEqual([1]);

    // 10 s later -> sends If-None-Match "e1" and receives 304.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(etags).toEqual([null, '"e1"']);
    expect(updates).toEqual([1]);

    // Hidden -> pauses timers completely.
    poller.setHidden(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(etags).toHaveLength(2);

    // Visible again -> resumes immediately, receives SERVED, stops polling.
    poller.setHidden(false);
    await Promise.resolve();
    expect(etags).toEqual([null, '"e1"', '"e1"']);
    expect(updates).toEqual([1, 1]);
    expect(vi.getTimerCount()).toBe(0);

    poller.dispose();
  });

  it('backs off 30 s -> 60 s -> stop when no rounds exist, and stops on 401 session ended', async () => {
    let calls = 0;
    const poller = new RoundPoller({
      fetchRounds: () => {
        calls++;
        return Promise.resolve({ notModified: false, etag: '"empty"', rounds: [] });
      },
      onRounds: () => {},
      onSessionEnded: () => {},
    });
    poller.start();
    await Promise.resolve();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    poller.dispose();

    // 401 calls onSessionEnded and leaves zero timers.
    let ended = 0;
    const expired = new RoundPoller({
      fetchRounds: () => Promise.reject(new ApiError(401, 'SESSION_INVALID')),
      onRounds: () => {},
      onSessionEnded: () => ended++,
    });
    expired.start();
    await Promise.resolve();
    expect(ended).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expired.dispose();
  });

  it('aborts in-flight fetches and clears timers on dispose', () => {
    let aborted = false;
    const poller = new RoundPoller({
      fetchRounds: (_etag, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
      onRounds: () => {},
      onSessionEnded: () => {},
    });
    poller.start();
    poller.dispose();
    expect(aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
