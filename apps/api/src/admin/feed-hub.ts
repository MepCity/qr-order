import { ApiError } from '../errors.js';

/** The limits below are per API process: N processes admit N times as many streams. */
export const DEFAULT_MAX_STREAMS_PER_SESSION = 4;
export const DEFAULT_MAX_STREAMS_PER_TENANT = 50;
export const DEFAULT_MAX_STREAMS_TOTAL = 500;
/** Notifications for one branch within this window wake its streams once. */
export const DEFAULT_WAKE_DEBOUNCE_MS = 150;
/** After the LISTEN connection is back, every stream re-reads within this spread. */
export const DEFAULT_WAKE_ALL_JITTER_MS = 1_000;

export interface StreamSubscriber {
  readonly branchId: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string;
  /** Re-reads the feed (a notification for its branch, a reconnect, the fallback poll). */
  wake(fromNotification: boolean): void;
  /** Checks the session again now (it ended, switched tenant or lost a membership). */
  revalidate(): void;
  /** Ends the stream cleanly (server shutdown). */
  close(destroy?: boolean): void;
}

export interface FeedHubOptions {
  readonly maxPerSession?: number;
  readonly maxPerTenant?: number;
  readonly maxTotal?: number;
  readonly wakeDebounceMs?: number;
  readonly wakeAllJitterMs?: number;
  /** [0, 1); injectable so tests can pin the jitter. */
  readonly random?: () => number;
}

export interface FeedHubStats {
  readonly total: number;
  readonly branches: number;
  readonly sessions: number;
  readonly tenants: number;
}

type Index = Map<string, Set<StreamSubscriber>>;

/**
 * In-process fan-out hub for the SSE streams of one API process, enforcing per-session,
 * per-tenant and per-process bounds. It carries no database rows: it only tells subscribers to
 * read, each under its own staff session (docs/kararlar.md 49). Wakes for one branch are coalesced
 * (`wakeDebounceMs`), and the wake of every stream after a reconnect is spread (`wakeAllJitterMs`)
 * so neither turns into a burst of reads.
 */
export class FeedHub {
  private readonly maxPerSession: number;
  private readonly maxPerTenant: number;
  private readonly maxTotal: number;
  private readonly debounceMs: number;
  private readonly jitterMs: number;
  private readonly random: () => number;
  private readonly byBranch: Index = new Map();
  private readonly bySession: Index = new Map();
  private readonly byUser: Index = new Map();
  private readonly byTenant: Index = new Map();
  private readonly all = new Set<StreamSubscriber>();
  private readonly pendingBranches = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly spreadWakes = new Set<ReturnType<typeof setTimeout>>();

  constructor(options: FeedHubOptions = {}) {
    this.maxPerSession = options.maxPerSession ?? DEFAULT_MAX_STREAMS_PER_SESSION;
    this.maxPerTenant = options.maxPerTenant ?? DEFAULT_MAX_STREAMS_PER_TENANT;
    this.maxTotal = options.maxTotal ?? DEFAULT_MAX_STREAMS_TOTAL;
    this.debounceMs = options.wakeDebounceMs ?? DEFAULT_WAKE_DEBOUNCE_MS;
    this.jitterMs = options.wakeAllJitterMs ?? DEFAULT_WAKE_ALL_JITTER_MS;
    this.random = options.random ?? Math.random;
  }

  /** Registers `sub` or throws 429 STREAM_LIMIT; returns an idempotent unregister callback. */
  register(sub: StreamSubscriber): () => void {
    if (
      this.all.size >= this.maxTotal ||
      (this.bySession.get(sub.sessionId)?.size ?? 0) >= this.maxPerSession ||
      (this.byTenant.get(sub.tenantId)?.size ?? 0) >= this.maxPerTenant
    ) {
      throw new ApiError(429, 'STREAM_LIMIT');
    }
    add(this.byBranch, sub.branchId, sub);
    add(this.bySession, sub.sessionId, sub);
    add(this.byUser, sub.userId, sub);
    add(this.byTenant, sub.tenantId, sub);
    this.all.add(sub);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      remove(this.byBranch, sub.branchId, sub);
      remove(this.bySession, sub.sessionId, sub);
      remove(this.byUser, sub.userId, sub);
      remove(this.byTenant, sub.tenantId, sub);
      this.all.delete(sub);
    };
  }

  /** A NOTIFY for `branchId` arrived: its streams read once the debounce window closes. */
  wakeBranch(branchId: string): void {
    if (!this.byBranch.has(branchId) || this.pendingBranches.has(branchId)) return;
    if (this.debounceMs <= 0) {
      this.flushBranch(branchId);
      return;
    }
    this.pendingBranches.set(
      branchId,
      setTimeout(() => this.flushBranch(branchId), this.debounceMs),
    );
  }

  /** Wakes every stream (the LISTEN connection is back), each at a random point of the spread. */
  wakeAll(): void {
    for (const sub of [...this.all]) {
      const timer = setTimeout(
        () => {
          this.spreadWakes.delete(timer);
          sub.wake(false);
        },
        Math.floor(this.random() * this.jitterMs),
      );
      this.spreadWakes.add(timer);
    }
  }

  /** A session ended or switched tenant: its streams check it now. */
  sessionChanged(sessionId: string): void {
    for (const sub of [...(this.bySession.get(sessionId) ?? [])]) sub.revalidate();
  }

  /** A membership of the user was revoked or changed: the user's streams check now. */
  userChanged(userId: string): void {
    for (const sub of [...(this.byUser.get(userId) ?? [])]) sub.revalidate();
  }

  /** Closes every open stream on graceful shutdown. */
  closeAll(): void {
    for (const timer of this.pendingBranches.values()) clearTimeout(timer);
    this.pendingBranches.clear();
    for (const timer of this.spreadWakes) clearTimeout(timer);
    this.spreadWakes.clear();
    for (const sub of [...this.all]) sub.close(true);
  }

  stats(): FeedHubStats {
    return {
      total: this.all.size,
      branches: this.byBranch.size,
      sessions: this.bySession.size,
      tenants: this.byTenant.size,
    };
  }

  private flushBranch(branchId: string): void {
    this.pendingBranches.delete(branchId);
    for (const sub of [...(this.byBranch.get(branchId) ?? [])]) sub.wake(true);
  }
}

function add(map: Index, key: string, sub: StreamSubscriber): void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(sub);
}

function remove(map: Index, key: string, sub: StreamSubscriber): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(sub);
  if (set.size === 0) map.delete(key);
}
