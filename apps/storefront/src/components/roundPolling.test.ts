import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './cart';
import type { GuestCallStatus, GuestRoundDto, RoundsFetchResult } from './guestApi';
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
      {
        notModified: false,
        etag: '"e1"',
        rounds: [makeRound({ status: 'PREPARING' })],
        calls: [],
      },
      { notModified: true },
      {
        notModified: false,
        etag: '"e2"',
        rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
        calls: [],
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
        return Promise.resolve({ notModified: false, etag: '"empty"', rounds: [], calls: [] });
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

function makeCall(overrides: Partial<GuestCallStatus> = {}): GuestCallStatus {
  return {
    id: 'c1',
    version: 1,
    kind: 'WAITER',
    state: 'OPEN',
    createdAt: '2026-12-14T10:00:00.000Z',
    acknowledgedAt: null,
    ...overrides,
  };
}

/** A fetch whose answers the test releases one by one. */
function controlledFetch() {
  const pending: ((result: RoundsFetchResult) => void)[] = [];
  const etags: (string | null)[] = [];
  return {
    pending,
    etags,
    fetchRounds: (etag: string | null) => {
      etags.push(etag);
      return new Promise<RoundsFetchResult>((resolve) => pending.push(resolve));
    },
  };
}

describe('RoundPoller ordering and calls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops a poll answer that started before a local change, then polls afresh', async () => {
    const io = controlledFetch();
    const seen: string[] = [];
    const poller = new RoundPoller({
      fetchRounds: io.fetchRounds,
      onRounds: (rounds) => seen.push(rounds.map((r) => r.state).join(',')),
      onSessionEnded: () => {},
    });
    poller.start();
    expect(io.pending).toHaveLength(1);
    // The guest withdraws while that poll is on the wire; the screen shows WITHDRAWN.
    poller.markLocalChange();
    poller.triggerNow();
    expect(io.pending).toHaveLength(1);
    // The old answer (still AWAITING) arrives late: dropped, not shown.
    io.pending[0]?.({ notModified: false, etag: '"old"', rounds: [makeRound()], calls: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([]);
    // A fresh poll ran at once, still without the dropped answer's ETag.
    expect(io.pending).toHaveLength(2);
    expect(io.etags).toEqual([null, null]);
    io.pending[1]?.({
      notModified: false,
      etag: '"new"',
      rounds: [makeRound({ state: 'WITHDRAWN', status: 'WITHDRAWN' })],
      calls: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['WITHDRAWN']);
    poller.dispose();
  });

  it('remembers a trigger that arrives during a poll and runs it right after', async () => {
    const io = controlledFetch();
    const poller = new RoundPoller({
      fetchRounds: io.fetchRounds,
      onRounds: () => {},
      onSessionEnded: () => {},
    });
    poller.start();
    poller.triggerNow();
    poller.triggerNow();
    expect(io.pending).toHaveLength(1);
    io.pending[0]?.({ notModified: false, etag: '"e1"', rounds: [makeRound()], calls: [] });
    await vi.advanceTimersByTimeAsync(0);
    // Exactly one follow-up, carrying the answer's ETag; no stray timer runs twice.
    expect(io.pending).toHaveLength(2);
    expect(io.etags).toEqual([null, '"e1"']);
    io.pending[1]?.({ notModified: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(io.pending).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(1);
    poller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a trigger while hidden runs when the tab shows again, even if every round is finished', async () => {
    let hidden = false;
    const io = controlledFetch();
    const poller = new RoundPoller({
      fetchRounds: io.fetchRounds,
      onRounds: () => {},
      onSessionEnded: () => {},
      isHidden: () => hidden,
    });
    poller.start();
    io.pending[0]?.({
      notModified: false,
      etag: '"done"',
      rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
      calls: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    hidden = true;
    poller.setHidden(true);
    poller.triggerNow();
    expect(io.pending).toHaveLength(1);
    hidden = false;
    poller.setHidden(false);
    expect(io.pending).toHaveLength(2);
    poller.dispose();
  });

  it('keeps polling on the active interval while a call is open, and lists the calls', async () => {
    const io = controlledFetch();
    const calls: string[] = [];
    const poller = new RoundPoller({
      fetchRounds: io.fetchRounds,
      onRounds: (_rounds, list) => calls.push(list.map((c) => c.state).join(',')),
      onSessionEnded: () => {},
      activeMs: 1_000,
    });
    poller.start();
    // Every round finished, but the waiter call is still open: keep asking.
    io.pending[0]?.({
      notModified: false,
      etag: '"a"',
      rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
      calls: [makeCall()],
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(io.pending).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(io.pending).toHaveLength(2);
    io.pending[1]?.({
      notModified: false,
      etag: '"b"',
      rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
      calls: [makeCall({ state: 'ACKNOWLEDGED', acknowledgedAt: '2026-12-14T10:01:00.000Z' })],
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(io.pending).toHaveLength(3);
    // The call is done: it drops out, and with nothing left the polling stops.
    io.pending[2]?.({
      notModified: false,
      etag: '"c"',
      rounds: [makeRound({ state: 'COMPLETED', status: 'SERVED' })],
      calls: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['OPEN', 'ACKNOWLEDGED', '']);
    expect(vi.getTimerCount()).toBe(0);
    expect(
      nextPollDelayMs({ hasToken: true, hidden: false, rounds: [], idleStep: 5, openCalls: 1 }),
    ).toBe(ROUND_POLL_INTERVALS.activeMs);
    poller.dispose();
  });
});
