import type { ConditionalFetch } from './guestPayApi';

/** Backoff delays in ms: 1 s, 2 s, 4 s, 8 s, 10 s, 10 s ... */
export function nextBackoffMs(step: number, maxMs = 10_000): number {
  const s = Math.max(0, Math.floor(step));
  return Math.min(maxMs, 1_000 * 2 ** Math.min(s, 10));
}

export interface BackoffPollerOptions<T> {
  readonly fetch: (etag: string | null, signal: AbortSignal) => Promise<ConditionalFetch<T>>;
  readonly onData: (data: T) => void;
  readonly isDone: (data: T) => boolean;
  readonly timeoutMs: number;
  readonly onTimeout: () => void;
  readonly onError?: (error: unknown) => boolean;
  readonly maxDelayMs?: number;
  /**
   * Polls every second until this long after start, then backs off from 1 s. For a guest who
   * watches a spinner (docs/tahsilat.md: redirected within 2 s of the session being ready).
   */
  readonly steadyMs?: number;
  readonly now?: () => number;
}

/**
 * Exponential backoff poller (1, 2, 4, 8, max 10 s; optionally every second at first) with ETag
 * support, timeout notification, and AbortController cancellation on dispose.
 */
export class BackoffPoller<T> {
  private disposed = false;
  private step = 0;
  private etag: string | null = null;
  private startedAt = 0;
  private timedOut = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private readonly now: () => number;
  private readonly maxDelayMs: number;

  constructor(private readonly opts: BackoffPollerOptions<T>) {
    this.now = opts.now ?? Date.now;
    this.maxDelayMs = opts.maxDelayMs ?? 10_000;
  }

  start(): void {
    if (this.disposed) return;
    this.startedAt = this.now();
    this.step = 0;
    this.timedOut = false;
    void this.tick();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.controller?.abort();
    this.controller = null;
  }

  private async tick(): Promise<void> {
    if (this.disposed) return;
    const controller = new AbortController();
    this.controller = controller;
    let done = false;
    try {
      const res = await this.opts.fetch(this.etag, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      if (!res.notModified) {
        this.etag = res.etag;
        this.opts.onData(res.data);
        done = this.opts.isDone(res.data);
      }
    } catch (error) {
      if (this.disposed || controller.signal.aborted) return;
      if (this.opts.onError?.(error)) {
        this.dispose();
        return;
      }
    } finally {
      if (this.controller === controller) this.controller = null;
    }
    if (done || this.disposed) return;
    if (!this.timedOut && this.now() - this.startedAt >= this.opts.timeoutMs) {
      this.timedOut = true;
      this.opts.onTimeout();
    }
    const steady = this.now() - this.startedAt < (this.opts.steadyMs ?? 0);
    const delay = nextBackoffMs(steady ? 0 : this.step++, this.maxDelayMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.disposed && !this.timedOut && this.now() - this.startedAt >= this.opts.timeoutMs) {
        this.timedOut = true;
        this.opts.onTimeout();
      }
      if (!this.disposed) void this.tick();
    }, delay);
  }
}
