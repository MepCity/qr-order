import type { PrivateSealingKey, ProviderRegistry } from '@qr/payments/service';
import { Accounts } from './accounts.js';
import {
  InjectedCrash,
  eachLimited,
  leaseOf,
  pgError,
  type CrashPoint,
  type Lease,
  type PaymentsLog,
  type StepContext,
} from './context.js';
import { PaymentsDb, type DeferKind, type PaymentsQueryable } from './db.js';
import { handleEvent } from './event-step.js';
import { handlePayment } from './payment-step.js';
import { handleRecheck } from './recheck-step.js';
import { reconcile, type ReconcileResult } from './reconcile.js';
import { handleRefund } from './refund-step.js';

export interface PaymentsServiceOptions {
  readonly db: PaymentsQueryable;
  readonly registry: ProviderRegistry;
  readonly keys: ReadonlyMap<number, PrivateSealingKey>;
  readonly log: PaymentsLog;
  readonly returnBase: string;
  readonly hookBase: string;
  readonly batchSize: number;
  readonly leaseSeconds: number;
  readonly concurrency: number;
  readonly invalidEventsThreshold: number;
  /** The reconciliation lane's lease per account and day (seconds). */
  readonly reconcileLeaseSeconds?: number;
  /** Claim rounds per step and cycle, so a cycle always ends. */
  readonly maxRounds?: number;
  readonly now?: () => Date;
  /** Tests: the monotonic clock leases are measured with. */
  readonly monotonic?: () => number;
  /** Tests: stop as if the process died at a point (throw InjectedCrash). */
  readonly crash?: (point: CrashPoint, id: string) => void | Promise<void>;
}

export interface CycleResult {
  payments: number;
  refunds: number;
  events: number;
  rounds: number;
  /** Items whose handling failed (each deferred with its own back-off). */
  failures: number;
  /** Claims or other whole-step calls that failed: the database itself (global back-off). */
  claimFailures: number;
}

const EXPIRE_EVERY_MS = 60_000;
export const DEFAULT_RECONCILE_LEASE_SECONDS = 300;

/**
 * The payments service (docs/tahsilat.md "Ödeme hizmeti"). One cycle: verify stored
 * notifications, work claimed payments, send and ask refunds, reject prepaid rounds past their
 * bound (each minute). Reconciliation is its own lane (reconcile(), run beside the cycles). Every
 * database call is its own transaction; a provider is called only after the claim committed and
 * only while the claim lasts for the call. Any number of instances can run: claims skip what
 * another holds, every write names its claim, and a lease that runs out hands the row on.
 *
 * Each round claims only as many items as there are lanes (concurrency), so no claimed item
 * waits in a queue while its lease runs (decision 61). An item that cannot be finished waits its
 * own back-off (defer_claim); a failing item never slows the others.
 */
export class PaymentsService {
  readonly ctx: StepContext;
  private lastExpire = 0;

  constructor(private readonly options: PaymentsServiceOptions) {
    const now = options.now ?? (() => new Date());
    this.ctx = {
      db: new PaymentsDb(options.db),
      accounts: new Accounts(options.registry, options.keys),
      keys: options.keys,
      log: options.log,
      returnBase: options.returnBase,
      hookBase: options.hookBase,
      invalidEventsThreshold: options.invalidEventsThreshold,
      now,
      crash: options.crash ?? (() => undefined),
      invalidCounts: new Map(),
      blockedReported: new Map(),
      unusableReported: new Set(),
      monotonic: options.monotonic ?? (() => performance.now()),
    };
  }

  /** The reconciliation lane: due accounts, one day each (see reconcile.ts). */
  async reconcile(): Promise<ReconcileResult> {
    return reconcile(
      this.ctx,
      this.options.reconcileLeaseSeconds ?? DEFAULT_RECONCILE_LEASE_SECONDS,
      Math.max(1, Math.min(2, this.options.concurrency)),
    );
  }

  /** One pass over every step. Throws only an injected crash; other failures are counted. */
  async cycle(flags: { expire?: boolean } = {}): Promise<CycleResult> {
    const result: CycleResult = {
      payments: 0,
      refunds: 0,
      events: 0,
      rounds: 0,
      failures: 0,
      claimFailures: 0,
    };
    const { db } = this.ctx;
    const lease = this.options.leaseSeconds;
    result.events = await this.step(
      'events',
      'EVENT',
      (n) => db.claimEvents(n, lease),
      (row) => row.event_id,
      handleEvent,
      result,
    );
    result.payments = await this.step(
      'payments',
      'PAYMENT',
      (n) => db.claimPayments(n, lease),
      (row) => row.payment_id,
      (ctx, row, lease) =>
        row.action === 'RECHECK' ? handleRecheck(ctx, row, lease) : handlePayment(ctx, row, lease),
      result,
    );
    result.refunds = await this.step(
      'refunds',
      'REFUND',
      (n) => db.claimRefunds(n, lease),
      (row) => row.refund_id,
      handleRefund,
      result,
    );
    const now = this.ctx.now().getTime();
    if (flags.expire ?? now - this.lastExpire >= EXPIRE_EVERY_MS) {
      this.lastExpire = now;
      result.rounds =
        (await this.guard(
          'expire',
          () => result.claimFailures++,
          async () => {
            const rows = await db.expirePrepaidRounds(this.options.batchSize);
            const rejected = rows.filter((row) => row.result === 'REJECTED');
            for (const row of rejected)
              this.ctx.log('info', 'round_expired', { roundId: row.round_id });
            return rejected.length;
          },
        )) || 0;
    }
    return result;
  }

  private async step<
    R extends {
      readonly action: string;
      readonly claim_token: string | null;
      readonly lease_ms: number | null;
    },
  >(
    name: string,
    kind: DeferKind,
    claim: (count: number) => Promise<R[]>,
    idOf: (row: R) => string | null,
    handle: (ctx: StepContext, row: R, lease: Lease) => Promise<void>,
    result: CycleResult,
  ): Promise<number> {
    let handled = 0;
    // As many as the lanes take at once: a claimed item never waits for a lane.
    const size = Math.max(1, Math.min(this.options.batchSize, this.options.concurrency));
    const rounds = this.options.maxRounds ?? Math.ceil((this.options.batchSize * 10) / size);
    for (let round = 0; round < rounds; round++) {
      const askedAt = this.ctx.monotonic();
      const rows = await this.guard(
        name + '_claim',
        () => result.claimFailures++,
        () => claim(size),
      );
      if (rows === 0 || rows.length === 0) break;
      await eachLimited(rows, size, async (row) => {
        const lease = leaseOf(row, askedAt);
        await this.guard(
          name,
          () => result.failures++,
          () => handle(this.ctx, row, lease),
          async () => {
            // The item failed on this side (a database error mid-way): it waits its back-off.
            const id = idOf(row);
            if (id && row.claim_token) await this.ctx.db.deferClaim(kind, id, row.claim_token);
          },
        );
      });
      const work = rows.filter((row) => row.action !== 'BLOCKED').length;
      handled += work;
      // Fewer than asked for, or only reports: nothing more is waiting now.
      if (work < size) break;
    }
    return handled;
  }

  /**
   * Runs `work`; a failure is logged and counted by `count` (0 returned), then `recover` runs
   * (its own failure only logged); an injected crash is rethrown.
   */
  private async guard<T>(
    name: string,
    count: () => void,
    work: () => Promise<T>,
    recover?: () => Promise<void>,
  ): Promise<T | 0> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof InjectedCrash) throw error;
      count();
      await recover?.().catch(() => undefined);
      const { code, constraint } = pgError(error);
      this.ctx.log('error', 'payments_step_failed', {
        step: name,
        code,
        constraint,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return 0;
    }
  }
}
