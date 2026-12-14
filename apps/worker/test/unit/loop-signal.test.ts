import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoopSignal } from '../../src/payments/loop-signal.js';

/** Whether `promise` settled by now (fake timers: only what has been advanced). */
async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  return done;
}

describe('the payments loop wait (O-2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits its delay when nothing happens', async () => {
    const signal = new LoopSignal();
    const wait = signal.wait(5_000, false);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
  });

  it('a nudge during a cycle skips the next wait, once', async () => {
    const signal = new LoopSignal();
    signal.nudge(); // during the cycle: nobody waits yet
    expect(await settled(signal.wait(5_000, false))).toBe(true);
    // Kept once only: the wait after it is a full one again.
    const next = signal.wait(5_000, false);
    expect(await settled(next)).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await settled(next)).toBe(true);
  });

  it('a nudge during a wait ends it', async () => {
    const signal = new LoopSignal();
    const wait = signal.wait(60_000, false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled(wait)).toBe(false);
    signal.nudge();
    expect(await settled(wait)).toBe(true);
    // The nudge was used up by that wait.
    expect(await settled(signal.wait(5_000, false))).toBe(false);
  });

  it('after a failure the back-off is kept: nudges before or during it do not shorten it', async () => {
    const signal = new LoopSignal();
    signal.nudge(); // during the failing cycle
    const backoff = signal.wait(20_000, true);
    expect(await settled(backoff)).toBe(false);
    signal.nudge(); // during the back-off
    await vi.advanceTimersByTimeAsync(19_999);
    expect(await settled(backoff)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(backoff)).toBe(true);
    // Neither nudge leaks into the wait after the back-off: the cycle in between saw the work.
    expect(await settled(signal.wait(5_000, false))).toBe(false);
  });

  it('stop wins: it ends a wait and a back-off, and later waits return at once', async () => {
    const signal = new LoopSignal();
    const wait = signal.wait(60_000, false);
    signal.stop();
    expect(signal.stopping).toBe(true);
    expect(await settled(wait)).toBe(true);

    const other = new LoopSignal();
    const backoff = other.wait(60_000, true);
    other.nudge();
    expect(await settled(backoff)).toBe(false);
    other.stop();
    expect(await settled(backoff)).toBe(true);
    expect(await settled(other.wait(60_000, true))).toBe(true);
    expect(await settled(other.wait(60_000, false))).toBe(true);
  });

  it('a zero delay does not wait', async () => {
    expect(await settled(new LoopSignal().wait(0, false))).toBe(true);
  });
});
