'use client';

import { useEffect, useState } from 'react';

export interface Debouncer<T> {
  schedule(value: T): void;
  flush(value: T): void;
  cancel(): void;
}

/** Pure timer-based debouncer (testable with fake timers, zero real sleeps). */
export function createDebouncer<T>(delayMs: number, onEmit: (value: T) => void): Debouncer<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return {
    schedule(value: T) {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        onEmit(value);
      }, delayMs);
    },
    flush(value: T) {
      cancel();
      onEmit(value);
    },
    cancel,
  };
}

/** Debounces a changing value by `delayMs`, resetting immediately when flushed externally. */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
