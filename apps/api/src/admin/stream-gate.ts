import { ApiError } from '../errors.js';

/** Default number of live-stream database reads one API process runs at once. */
export const DEFAULT_STREAM_READ_CONCURRENCY = 3;
/**
 * Default number of reads that may wait for a slot. One per open stream is the normal worst case
 * (a notification wakes every stream of a branch), so the default is the process's stream limit
 * (DEFAULT_MAX_STREAMS_TOTAL in feed-hub.ts); a read beyond it is refused, not queued.
 */
export const DEFAULT_STREAM_READ_QUEUE = 500;

export interface StreamGateStats {
  /** Reads running now. */
  readonly active: number;
  /** Reads waiting for a slot now. */
  readonly waiting: number;
  /** The most reads that ever ran at once (tests assert the bound with it). */
  readonly peak: number;
  /** Reads run so far. */
  readonly runs: number;
  /** Reads refused because the queue was full. */
  readonly refused: number;
  /** Waiting reads whose caller went away (client gone, stream closed) before they ran. */
  readonly cancelled: number;
}

/** Thrown to a waiting read whose signal fired before it got a slot. */
export class StreamGateCancelled extends Error {
  constructor() {
    super('stream read cancelled while waiting');
    this.name = 'StreamGateCancelled';
  }
}

interface Waiter {
  readonly grant: () => void;
  readonly cancel: () => void;
}

/**
 * A counting semaphore in front of every live-stream read (docs/kararlar.md 49). Stream reads use
 * the staff pool like every admin request; the gate keeps at most `concurrency` of its
 * connections busy with them, so a burst of notifications for hundreds of open streams queues
 * here instead of starving the pool that serves real staff requests. Waiters are served first in,
 * first out. The queue is bounded (`maxWaiting`): a read beyond it is refused with the stream
 * limit answer (429 STREAM_LIMIT, Retry-After) instead of waiting without end, and a waiting read
 * whose signal fires (the client left, the stream closed) leaves the queue at once.
 */
export class StreamGate {
  private active = 0;
  private peak = 0;
  private runs = 0;
  private refused = 0;
  private cancelled = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    readonly concurrency = DEFAULT_STREAM_READ_CONCURRENCY,
    readonly maxWaiting = DEFAULT_STREAM_READ_QUEUE,
  ) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError('stream read concurrency must be a positive integer');
    }
    if (!Number.isInteger(maxWaiting) || maxWaiting < 0) {
      throw new RangeError('stream read queue must be a non-negative integer');
    }
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new StreamGateCancelled();
    if (this.active >= this.concurrency) {
      if (this.queue.length >= this.maxWaiting) {
        this.refused += 1;
        throw new ApiError(429, 'STREAM_LIMIT', undefined, 1);
      }
      await this.wait(signal);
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
      if (next) next.grant();
      else this.active -= 1;
    }
  }

  stats(): StreamGateStats {
    return {
      active: this.active,
      waiting: this.queue.length,
      peak: this.peak,
      runs: this.runs,
      refused: this.refused,
      cancelled: this.cancelled,
    };
  }

  private wait(signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => waiter.cancel();
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        cancel: () => {
          const index = this.queue.indexOf(waiter);
          if (index === -1) return;
          this.queue.splice(index, 1);
          this.cancelled += 1;
          signal?.removeEventListener('abort', onAbort);
          reject(new StreamGateCancelled());
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
