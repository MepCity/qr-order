import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDebouncer } from './debounce';

describe('createDebouncer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid updates and emits only the latest value after the delay', () => {
    vi.useFakeTimers();
    const emitted: string[] = [];
    const debouncer = createDebouncer<string>(250, (v) => emitted.push(v));

    debouncer.schedule('l');
    vi.advanceTimersByTime(100);
    debouncer.schedule('la');
    vi.advanceTimersByTime(100);
    debouncer.schedule('latte');
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(249);
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['latte']);
  });

  it('supports immediate flush and cancel without duplicate emissions', () => {
    vi.useFakeTimers();
    const emitted: string[] = [];
    const debouncer = createDebouncer<string>(250, (v) => emitted.push(v));

    debouncer.schedule('es');
    debouncer.flush('espresso');
    vi.advanceTimersByTime(500);
    expect(emitted).toEqual(['espresso']);

    debouncer.schedule('tea');
    debouncer.cancel();
    vi.advanceTimersByTime(500);
    expect(emitted).toEqual(['espresso']);
  });
});
