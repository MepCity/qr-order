import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withinBudget } from './first-byte';

describe('first-byte budget', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a fast menu is the answer of every caller and leaves no timer behind', async () => {
    const settled = withinBudget(Promise.resolve('menu'), 1000);
    expect(await settled).toBe('menu');
    expect(await settled).toBe('menu');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a slow menu is late for every caller, even if it resolves between their reads', async () => {
    let resolve!: (value: string) => void;
    const menu = new Promise<string>((done) => (resolve = done));
    const settled = withinBudget(menu, 1000);
    const first = settled;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await first).toBeUndefined();
    resolve('menu');
    await vi.advanceTimersByTimeAsync(0);
    expect(await settled).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a menu arriving just inside the budget wins and clears the timer', async () => {
    let resolve!: (value: string) => void;
    const settled = withinBudget(new Promise<string>((done) => (resolve = done)), 1000);
    await vi.advanceTimersByTimeAsync(999);
    resolve('menu');
    expect(await settled).toBe('menu');
    expect(vi.getTimerCount()).toBe(0);
  });
});
