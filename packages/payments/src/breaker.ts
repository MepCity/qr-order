export interface BreakerOptions {
  /** Consecutive failures that open the breaker. */
  readonly failureThreshold: number;
  /** How long it stays open before one trial request is let through. */
  readonly openMs: number;
  /** For tests: the clock. */
  readonly now?: () => number;
}

export type BreakerState = 'closed' | 'open' | 'half_open';

/**
 * A circuit breaker per provider client: after `failureThreshold` failures in a row every
 * request fails at once for `openMs`; then exactly one trial request goes through (half open),
 * and its success closes the breaker, its failure opens it again.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private trial = false;
  private readonly now: () => number;

  constructor(private readonly options: BreakerOptions) {
    if (!(options.failureThreshold >= 1 && options.openMs >= 0))
      throw new RangeError('Invalid breaker options');
    this.now = options.now ?? Date.now;
  }

  get state(): BreakerState {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.options.openMs ? 'half_open' : 'open';
  }

  /** Whether a request may go out now. */
  admit(): boolean {
    const state = this.state;
    if (state === 'closed') return true;
    if (state === 'open' || this.trial) return false;
    this.trial = true;
    return true;
  }

  record(success: boolean): void {
    if (success) {
      this.failures = 0;
      this.openedAt = null;
      this.trial = false;
      return;
    }
    this.failures++;
    if (this.trial || this.failures >= this.options.failureThreshold) {
      this.openedAt = this.now();
      this.trial = false;
    }
  }
}
