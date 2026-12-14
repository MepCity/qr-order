import { AWAITING_ROUND_STATES, type GuestRoundStatus, type RoundState } from '@qr/domain';
import { ApiError } from './cart';
import type { GuestRoundDto, RoundsFetchResult } from './guestApi';

export const ROUND_POLL_INTERVALS = {
  /** Poll every 10 s while any round is still active/pending and the tab is visible. */
  activeMs: 10_000,
  /** Back off to 30 s then 60 s when nothing is pending, then stop. */
  idleBackoffMs: [30_000, 60_000] as readonly number[],
} as const;

const TERMINAL_STATUSES: ReadonlySet<GuestRoundStatus> = new Set([
  'SERVED',
  'REJECTED',
  'CANCELLED',
  'WITHDRAWN',
]);

export function isTerminalGuestStatus(status: GuestRoundStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function isWithdrawableState(state: RoundState): boolean {
  return (AWAITING_ROUND_STATES as readonly string[]).includes(state);
}

export function hasActiveRound(rounds: readonly Pick<GuestRoundDto, 'status'>[]): boolean {
  return rounds.some((r) => !isTerminalGuestStatus(r.status));
}

export function allRoundsFinished(rounds: readonly Pick<GuestRoundDto, 'status'>[]): boolean {
  return rounds.length > 0 && rounds.every((r) => isTerminalGuestStatus(r.status));
}

/**
 * Computes the next poll delay in ms, or null when polling should stop/pause.
 * - No session token or hidden tab -> null (paused/stopped).
 * - All rounds finished -> null (stopped).
 * - At least one round still active/pending -> 10 s.
 * - No rounds yet -> 30 s, then 60 s, then null.
 */
export function nextPollDelayMs(input: {
  readonly hasToken: boolean;
  readonly hidden: boolean;
  readonly rounds: readonly Pick<GuestRoundDto, 'status'>[];
  readonly idleStep: number;
}): number | null {
  if (!input.hasToken || input.hidden) return null;
  if (allRoundsFinished(input.rounds)) return null;
  if (hasActiveRound(input.rounds)) return ROUND_POLL_INTERVALS.activeMs;
  return ROUND_POLL_INTERVALS.idleBackoffMs[input.idleStep] ?? null;
}

export interface RoundPollerOptions {
  readonly fetchRounds: (etag: string | null, signal: AbortSignal) => Promise<RoundsFetchResult>;
  readonly onRounds: (rounds: readonly GuestRoundDto[]) => void;
  readonly onSessionEnded: () => void;
  readonly isHidden?: () => boolean;
}

/**
 * Pure TypeScript polling coordinator for `GET /v1/q/{token}/rounds` with `If-None-Match` (304),
 * backoff (10 s -> 30 s -> 60 s -> stop), visibility pause/resume, 401 session-ended handling,
 * and clean timer/abort disposal.
 */
export class RoundPoller {
  private disposed = false;
  private hidden: boolean;
  private active = true;
  private inFlight = false;
  private etag: string | null = null;
  private rounds: readonly GuestRoundDto[] = [];
  private idleStep = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;

  constructor(private readonly opts: RoundPollerOptions) {
    this.hidden = opts.isHidden ? opts.isHidden() : false;
  }

  start(): void {
    if (this.disposed || !this.active) return;
    if (!this.hidden) void this.pollNow();
  }

  triggerNow(): void {
    if (this.disposed || !this.active) return;
    this.idleStep = 0;
    this.clearTimer();
    if (!this.hidden) void this.pollNow();
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    const wasHidden = this.hidden;
    this.hidden = hidden;
    if (hidden) {
      this.clearTimer();
      return;
    }
    if (wasHidden && this.active && !allRoundsFinished(this.rounds)) {
      this.clearTimer();
      void this.pollNow();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.clearTimer();
    this.controller?.abort();
    this.controller = null;
  }

  private async pollNow(): Promise<void> {
    if (this.disposed || !this.active || this.hidden || this.inFlight) return;
    this.inFlight = true;
    this.clearTimer();
    const controller = new AbortController();
    this.controller = controller;
    try {
      const result = await this.opts.fetchRounds(this.etag, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      if (!result.notModified) {
        this.etag = result.etag;
        this.rounds = result.rounds;
        this.opts.onRounds(result.rounds);
      }
      if (hasActiveRound(this.rounds)) {
        this.idleStep = 0;
      } else if (this.rounds.length === 0) {
        this.scheduleNext();
        this.idleStep++;
        return;
      }
      this.scheduleNext();
    } catch (error) {
      if (this.disposed || controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) {
        this.active = false;
        this.clearTimer();
        this.opts.onSessionEnded();
        return;
      }
      // Transient network error: retry on the active schedule while visible.
      if (!this.hidden) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.pollNow();
        }, ROUND_POLL_INTERVALS.activeMs);
      }
    } finally {
      this.inFlight = false;
      if (this.controller === controller) this.controller = null;
    }
  }

  private scheduleNext(): void {
    const delay = nextPollDelayMs({
      hasToken: this.active,
      hidden: this.hidden,
      rounds: this.rounds,
      idleStep: this.idleStep,
    });
    if (delay === null || this.disposed) return;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pollNow();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
