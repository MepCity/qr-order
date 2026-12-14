'use client';

import { useSyncExternalStore } from 'react';

export interface TickerHost {
  readonly now: () => number;
  readonly setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearInterval: (id: ReturnType<typeof setInterval>) => void;
  /** The page's visibility; absent outside a browser. */
  readonly doc?: {
    readonly hidden: boolean;
    addEventListener(type: 'visibilitychange', fn: () => void): void;
    removeEventListener(type: 'visibilitychange', fn: () => void): void;
  };
}

/**
 * One clock for every ticket age on a board: a single interval while anything listens, none
 * while the tab is hidden (the time jumps forward when it shows again) or nothing listens.
 */
export class Ticker {
  private readonly listeners = new Set<() => void>();
  private id: ReturnType<typeof setInterval> | null = null;
  private current: number;

  constructor(
    private readonly host: TickerHost,
    private readonly periodMs = 1000,
  ) {
    this.current = host.now();
  }

  readonly getNow = (): number => this.current;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.host.doc?.addEventListener('visibilitychange', this.onVisibility);
      this.tick();
      this.resume();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.pause();
      this.host.doc?.removeEventListener('visibilitychange', this.onVisibility);
    };
  };

  /** Intervals running now (tests). */
  get running(): boolean {
    return this.id !== null;
  }

  private readonly onVisibility = () => {
    if (this.host.doc?.hidden) this.pause();
    else {
      this.tick();
      this.resume();
    }
  };

  private resume(): void {
    if (this.id !== null || this.host.doc?.hidden) return;
    this.id = this.host.setInterval(() => this.tick(), this.periodMs);
  }

  private pause(): void {
    if (this.id === null) return;
    this.host.clearInterval(this.id);
    this.id = null;
  }

  private tick(): void {
    this.current = this.host.now();
    for (const listener of this.listeners) listener();
  }
}

let shared: Ticker | null = null;

function sharedTicker(): Ticker {
  shared ??= new Ticker({
    now: Date.now,
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    ...(typeof document !== 'undefined' ? { doc: document } : {}),
  });
  return shared;
}

/** The current time, from the shared once-a-second clock. */
export function useNow(): number {
  const ticker = sharedTicker();
  return useSyncExternalStore(ticker.subscribe, ticker.getNow, ticker.getNow);
}
