import type { BoundProvider, CallKind, PrivateSealingKey } from '@qr/payments/service';
import type { Accounts, AccountRow, Binding } from './accounts.js';
import type { DeferKind, PaymentsDb } from './db.js';

/**
 * Structured log of the payments service: an event name and fields that are ids, actions,
 * results, reasons and counts. Never a credential, buyer data, a notification body, a
 * signature, a redirect address or a provider's free text.
 */
export type PaymentsLog = (
  level: 'info' | 'warn' | 'error',
  event: string,
  fields?: Readonly<Record<string, string | number | boolean | null>>,
) => void;

/**
 * Points between the steps of one item where a test can make the service stop as if the
 * process died: after the claim committed (`…:claimed`) and after the provider answered, before
 * anything was recorded (`…:called`). Throwing InjectedCrash from the hook ends the whole cycle
 * at once. (A crash after the record needs no point of its own: the record is one committed
 * statement, and what follows it only logs.)
 */
export type CrashPoint =
  | 'payment:claimed'
  | 'payment:called'
  | 'refund:claimed'
  | 'refund:called'
  | 'event:claimed'
  | 'event:called';

export class InjectedCrash extends Error {
  constructor(readonly point: CrashPoint) {
    super('injected crash at ' + point);
  }
}

export interface StepContext {
  readonly db: PaymentsDb;
  readonly accounts: Accounts;
  readonly keys: ReadonlyMap<number, PrivateSealingKey>;
  readonly log: PaymentsLog;
  readonly returnBase: string;
  readonly hookBase: string;
  readonly invalidEventsThreshold: number;
  readonly now: () => Date;
  readonly crash: (point: CrashPoint, id: string) => void | Promise<void>;
  /** Invalid notifications per account and hour (this instance's count). */
  readonly invalidCounts: Map<string, number>;
  /** When a BLOCKED account was last reported, so the log is not flooded. */
  readonly blockedReported: Map<string, number>;
  /** ACCOUNT_UNUSABLE findings this instance wrote or saw (account:reason:day). */
  readonly unusableReported: Set<string>;
  /** A monotonic clock (ms) for leases: wall-clock jumps do not stretch a claim. */
  readonly monotonic: () => number;
}

/**
 * The service's claim on one item (decision 61): the token every write names, and until when
 * (monotonic) the claim is safely the service's — the lease as granted, counted from before the
 * claim was asked for, less a margin for the write that follows the provider's answer.
 */
export interface Lease {
  readonly token: string | null;
  readonly until: number;
}

/** Kept back from every lease for the database write after a provider call. */
export const LEASE_MARGIN_MS = 1_000;

export function leaseOf(
  row: { readonly claim_token: string | null; readonly lease_ms: number | null },
  askedAt: number,
): Lease {
  return { token: row.claim_token, until: askedAt + (row.lease_ms ?? 0) - LEASE_MARGIN_MS };
}

/**
 * Whether the claim lasts for one more provider call of this kind, at its worst (deadline and
 * retries). If not, the call is not made: the item is given back unsent (MEDIUM 2).
 */
export function leaseAllows(
  ctx: StepContext,
  lease: Lease,
  provider: BoundProvider,
  kind: CallKind,
): boolean {
  return lease.until - ctx.monotonic() >= provider.worstCaseMs(kind);
}

/**
 * An item the service could not finish now waits its own back-off (ledger.defer_claim:
 * 10 s, doubling, at most 10 minutes); the claim ends. STALE: another holder has it meanwhile.
 */
export async function defer(
  ctx: StepContext,
  kind: DeferKind,
  id: string,
  lease: Lease,
  reason: string,
): Promise<void> {
  const result = await ctx.db.deferClaim(kind, id, lease.token);
  ctx.log('info', 'payments_deferred', { kind, id, reason, result: result ?? 'MISSING' });
}

/**
 * The account cannot be used by this service (no adapter, no or unreadable credential, a
 * credential the adapter refuses): one ACCOUNT_UNUSABLE finding per account, reason and UTC day,
 * logged only when new. The caller ends the item for good where it can (decision 59).
 */
export async function unusable(
  ctx: StepContext,
  row: AccountRow,
  binding: Extract<Binding, { ok: false }>,
): Promise<void> {
  const day = ctx.now().toISOString().slice(0, 10);
  const key = `${row.account_id}:${binding.reason}:${day}`;
  if (ctx.unusableReported.has(key)) return;
  ctx.unusableReported.add(key);
  if (ctx.unusableReported.size > 10_000) ctx.unusableReported.clear();
  const fresh = await ctx.db.recordFinding({
    accountId: row.account_id,
    kind: 'ACCOUNT_UNUSABLE',
    dedupe: `ACCOUNT_UNUSABLE:${key}`,
    details: { reason: binding.reason, at: day },
  });
  if (fresh)
    ctx.log('warn', 'payments_account_unusable', {
      accountId: row.account_id,
      provider: row.provider,
      mode: row.account_mode,
      reason: binding.reason,
    });
}

/** The short reason an event of an unusable account is marked INVALID with. */
export const unusableEventReason = (binding: Extract<Binding, { ok: false }>) =>
  binding.reason === 'NO_ADAPTER' ? 'NO_ADAPTER' : 'CREDENTIAL';

/** Logs a switched-off account with work waiting, at most once an hour per account. */
export function reportBlocked(ctx: StepContext, row: AccountRow, kind: string): void {
  const key = kind + ':' + row.account_id;
  const now = ctx.now().getTime();
  if ((ctx.blockedReported.get(key) ?? 0) > now - 3_600_000) return;
  ctx.blockedReported.set(key, now);
  ctx.log('warn', 'payments_blocked', {
    kind,
    accountId: row.account_id,
    provider: row.provider,
    mode: row.account_mode,
  });
}

/** A provider reference fit for the database (printable ASCII, 1–128), or null. */
export const safeReference = (value: string | null | undefined): string | null =>
  value && /^[\x21-\x7e]{1,128}$/.test(value) ? value : null;

/** The SQLSTATE and constraint of a database error, for the log and for decisions. */
export function pgError(error: unknown): { code: string | null; constraint: string | null } {
  if (typeof error !== 'object' || error === null) return { code: null, constraint: null };
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  return {
    code: typeof code === 'string' ? code : null,
    constraint: typeof constraint === 'string' ? constraint : null,
  };
}

/**
 * Runs `work` over `items`, at most `limit` at a time. A throw (only an injected crash gets
 * this far: the steps handle their own failures) stops the lanes from taking more items.
 */
export async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let stopped = false;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!stopped && next < items.length) {
      const item = items[next++] as T;
      try {
        await work(item);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  });
  const results = await Promise.allSettled(lanes);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}
