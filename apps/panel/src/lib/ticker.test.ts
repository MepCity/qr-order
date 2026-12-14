import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ticker, type TickerHost } from './ticker';

function host() {
  const listeners = new Set<() => void>();
  const doc = {
    hidden: false,
    addEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.add(fn),
    removeEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.delete(fn),
  };
  const h: TickerHost = {
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    doc,
  };
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    for (const fn of listeners) fn();
  };
  return { h, setHidden, listeners };
}

describe('Ticker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs one interval for any number of cards and none without them', () => {
    const { h, listeners } = host();
    const ticker = new Ticker(h);
    const ticks: number[] = [0, 0, 0];
    const offs = ticks.map((_, i) => ticker.subscribe(() => ticks[i]!++));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(3000);
    // One tick on subscribe of the first card, then one per second for all.
    expect(ticks).toEqual([4, 3, 3]);
    expect(ticker.getNow()).toBe(Date.now());
    for (const off of offs) off();
    expect(vi.getTimerCount()).toBe(0);
    expect(ticker.running).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it('stops while the tab is hidden and catches up when it shows', () => {
    const { h, setHidden } = host();
    const ticker = new Ticker(h);
    let ticks = 0;
    const off = ticker.subscribe(() => ticks++);
    setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    const before = ticks;
    vi.advanceTimersByTime(10_000);
    expect(ticks).toBe(before);
    setHidden(false);
    expect(ticks).toBe(before + 1);
    expect(ticker.getNow()).toBe(Date.now());
    expect(vi.getTimerCount()).toBe(1);
    off();
    expect(vi.getTimerCount()).toBe(0);
  });
});
