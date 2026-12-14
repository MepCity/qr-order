/** Default number of live-stream database reads one API process runs at once. */
export const DEFAULT_STREAM_READ_CONCURRENCY = 3;

export interface StreamGateStats {
  /** Reads running now. */
  readonly active: number;
  /** Reads waiting for a slot now. */
  readonly waiting: number;
  /** The most reads that ever ran at once (tests assert the bound with it). */
  readonly peak: number;
  /** Reads run so far. */
  readonly runs: number;
}

/**
 * A counting semaphore in front of every live-stream read (docs/kararlar.md 49). Stream reads use
 * the staff pool like every admin request; the gate keeps at most `concurrency` of its
 * connections busy with them, so a burst of notifications for hundreds of open streams queues
 * here instead of starving the pool that serves real staff requests. Waiters are served first in,
 * first out.
 */
export class StreamGate {
  private active = 0;
  private peak = 0;
  private runs = 0;
  private readonly queue: (() => void)[] = [];

  constructor(readonly concurrency = DEFAULT_STREAM_READ_CONCURRENCY) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError('stream read concurrency must be a positive integer');
    }
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.active += 1;
    }
    this.peak = Math.max(this.peak, this.active);
    this.runs += 1;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      // The slot passes straight to the next waiter; `active` stays the same.
      if (next) next();
      else this.active -= 1;
    }
  }

  stats(): StreamGateStats {
    return { active: this.active, waiting: this.queue.length, peak: this.peak, runs: this.runs };
  }
}
