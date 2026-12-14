import { AWAITING_ROUND_STATES, type GuestRoundStatus, type RoundState } from '@qr/domain';
import { ApiError } from './cart';
import type { GuestCallStatus, GuestRoundDto, RoundsFetchResult } from './guestApi';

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
 * - A call of the table still open or acknowledged -> the active interval (10 s), so the guest
 *   sees "görüldü" and the chip goes when the call is done.
 * - All rounds finished -> null (stopped).
 * - At least one round still active/pending -> the active interval (10 s).
 * - No rounds yet -> 30 s, then 60 s, then null.
 * `activeMs` replaces the 10 s only in the lab (QR_GUEST_POLL_MS, src/poll-config.mjs).
 */
export function nextPollDelayMs(input: {
  readonly hasToken: boolean;
  readonly hidden: boolean;
  readonly rounds: readonly Pick<GuestRoundDto, 'status'>[];
  readonly idleStep: number;
  readonly openCalls?: number;
  readonly activeMs?: number;
}): number | null {
  if (!input.hasToken || input.hidden) return null;
  const activeMs = input.activeMs ?? ROUND_POLL_INTERVALS.activeMs;
  if ((input.openCalls ?? 0) > 0) return activeMs;
  if (allRoundsFinished(input.rounds)) return null;
  if (hasActiveRound(input.rounds)) return activeMs;
  return ROUND_POLL_INTERVALS.idleBackoffMs[input.idleStep] ?? null;
}

export interface RoundPollerOptions {
  readonly fetchRounds: (etag: string | null, signal: AbortSignal) => Promise<RoundsFetchResult>;
  readonly onRounds: (rounds: readonly GuestRoundDto[], calls: readonly GuestCallStatus[]) => void;
  readonly onSessionEnded: () => void;
  readonly isHidden?: () => boolean;
  /** The active interval; only the lab shortens it (QR_GUEST_POLL_MS). */
  readonly activeMs?: number;
}

/**
 * Pure TypeScript polling coordinator for `GET /v1/q/{token}/rounds` with `If-None-Match` (304),
 * backoff (10 s -> 30 s -> 60 s -> stop), visibility pause/resume, 401 session-ended handling,
 * and clean timer/abort disposal. Two ordering rules keep the screen right:
 * - A poll that started before a local change (`markLocalChange`, e.g. a withdrawal the guest just
 *   made) never overwrites the newer local state: its answer is dropped and a fresh poll runs.
 * - A trigger that arrives while a poll is in flight is remembered and runs right after it.
 */
export class RoundPoller {
  private disposed = false;
  private hidden: boolean;
  private active = true;
  private inFlight = false;
  private pendingTrigger = false;
  private localVersion = 0;
  private etag: string | null = null;
  private rounds: readonly GuestRoundDto[] = [];
  private calls: readonly GuestCallStatus[] = [];
  private idleStep = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;

  constructor(private readonly opts: RoundPollerOptions) {
    this.hidden = opts.isHidden ? opts.isHidden() : false;
  }

  private get activeMs(): number {
    return this.opts.activeMs ?? ROUND_POLL_INTERVALS.activeMs;
  }

  start(): void {
    if (this.disposed || !this.active) return;
    if (!this.hidden) void this.pollNow();
  }

  triggerNow(): void {
    if (this.disposed || !this.active) return;
    this.idleStep = 0;
    if (this.inFlight) {
      this.pendingTrigger = true;
      return;
    }
    this.clearTimer();
    if (!this.hidden) void this.pollNow();
    else this.pendingTrigger = true;
  }

  /**
   * The screen changed locally (a withdrawal or a call the guest made): an answer to a poll that
   * was already running is older than that and is dropped. Call `triggerNow` to fetch afresh.
   */
  markLocalChange(): void {
    if (this.disposed) return;
    this.localVersion++;
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    const wasHidden = this.hidden;
    this.hidden = hidden;
    if (hidden) {
      this.clearTimer();
      return;
    }
    const due = this.pendingTrigger || this.calls.length > 0 || !allRoundsFinished(this.rounds);
    if (wasHidden && this.active && due) {
      this.pendingTrigger = false;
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
    this.pendingTrigger = false;
    this.clearTimer();
    const controller = new AbortController();
    this.controller = controller;
    const startedAt = this.localVersion;
    try {
      const result = await this.opts.fetchRounds(this.etag, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      if (this.localVersion !== startedAt) {
        // Older than what the guest did meanwhile: drop it and ask again at once.
        this.pendingTrigger = true;
        return;
      }
      if (!result.notModified) {
        this.etag = result.etag;
        this.rounds = result.rounds;
        this.calls = result.calls;
        this.opts.onRounds(result.rounds, result.calls);
      }
      if (hasActiveRound(this.rounds) || this.calls.length > 0) {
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
        this.pendingTrigger = false;
        this.clearTimer();
        this.opts.onSessionEnded();
        return;
      }
      // Transient network error: retry on the active schedule while visible.
      if (!this.hidden) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.pollNow();
        }, this.activeMs);
      }
    } finally {
      this.inFlight = false;
      if (this.controller === controller) this.controller = null;
      if (this.pendingTrigger && !this.disposed && this.active && !this.hidden) {
        this.pendingTrigger = false;
        this.clearTimer();
        void this.pollNow();
      }
    }
  }

  private scheduleNext(): void {
    const delay = nextPollDelayMs({
      hasToken: this.active,
      hidden: this.hidden,
      rounds: this.rounds,
      idleStep: this.idleStep,
      openCalls: this.calls.length,
      activeMs: this.activeMs,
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
