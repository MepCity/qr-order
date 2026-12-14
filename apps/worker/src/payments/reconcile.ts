import type { ProviderTransaction } from '@qr/payments/service';
import {
  eachLimited,
  leaseAllows,
  leaseOf,
  safeReference,
  unusable,
  type Lease,
  type StepContext,
} from './context.js';
import type { ClaimedReconciliation, WindowRow } from './db.js';

/**
 * Reconciliation (docs/tahsilat.md "Mutabakat"), on its own lane and schedule: each account is
 * claimed for one UTC day at a time (ledger.claim_reconciliation keeps every account's last
 * reconciled day, so a day missed while the service was down or the provider failed is caught
 * up, at most a week back). The provider's list of the day (with an hour's margin each side)
 * is compared with ours (reconcile_window, which returns captured_minor/captured_currency for
 * captured payments). Differences are recorded as findings, each once per subject+kind (dedupe
 * key); transient provider states (PENDING) defer marking the day reconciled for at most
 * RECONCILE_PENDING_DEFER_MAX_MS after the UTC day ends, after which still-PENDING records are
 * written as PROVIDER_PENDING_STALE findings and the day is marked reconciled so later days
 * proceed; nothing in the ledger balance changes here.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/**
 * Maximum time after a UTC day ends during which still-PENDING provider records defer marking the
 * day reconciled. Beyond this bound (24 hours after the day ended), each remaining PENDING record
 * is emitted as a PROVIDER_PENDING_STALE finding and the day is marked reconciled.
 */
export const RECONCILE_PENDING_DEFER_MAX_MS = 24 * HOUR_MS;
/** Accounts claimed per round, and rounds per run (a run catches up several days). */
const RECONCILE_BATCH = 5;
const RECONCILE_ROUNDS = 20;

type ReconcileFindingKind =
  | 'MISSING_PROVIDER'
  | 'MISSING_LOCAL'
  | 'AMOUNT_MISMATCH'
  | 'CURRENCY_MISMATCH'
  | 'STATE_MISMATCH'
  | 'DUPLICATE_PROVIDER_REF'
  | 'REFERENCE_CONFLICT'
  | 'PROVIDER_PENDING_STALE'
  | 'PROVIDER_DATA_MISSING';

export interface ReconcileResult {
  accounts: number;
  skipped: number;
  findings: number;
}

export async function reconcile(
  ctx: StepContext,
  leaseSeconds: number,
  concurrency = 2,
): Promise<ReconcileResult> {
  const result: ReconcileResult = { accounts: 0, skipped: 0, findings: 0 };
  for (let round = 0; round < RECONCILE_ROUNDS; round++) {
    const askedAt = ctx.monotonic();
    const claimed = await ctx.db.claimReconciliation(RECONCILE_BATCH, leaseSeconds);
    if (claimed.length === 0) break;
    await eachLimited(claimed, concurrency, async (account) => {
      const done = await reconcileDay(ctx, account, leaseOf(account, askedAt), result);
      if (done) result.accounts++;
      else result.skipped++;
    });
    if (claimed.length < RECONCILE_BATCH) break;
  }
  if (result.accounts || result.skipped || result.findings)
    ctx.log('info', 'reconcile', { ...result });
  return result;
}

/** One account's day; false when it was left for later (its lease runs out, then it is retried). */
async function reconcileDay(
  ctx: StepContext,
  account: ClaimedReconciliation,
  lease: Lease,
  result: ReconcileResult,
): Promise<boolean> {
  const binding = ctx.accounts.bind(account);
  if (!binding.ok) {
    await unusable(ctx, account, binding);
    return false;
  }
  if (!binding.adapter.capabilities.list) {
    // Nothing to compare with: the day is done (no provider list exists).
    await ctx.db.markReconciled(account.account_id, account.claim_token, account.day);
    return true;
  }
  if (!leaseAllows(ctx, lease, binding.provider, 'read')) return false;
  const day = Date.parse(account.day + 'T00:00:00Z');
  const dayEnd = day + DAY_MS;
  const deferExpired = ctx.now().getTime() - dayEnd > RECONCILE_PENDING_DEFER_MAX_MS;
  const from = new Date(day - HOUR_MS);
  const to = new Date(dayEnd + HOUR_MS);
  const listed = await binding.provider.list({ from, to });
  if (listed.kind === 'unknown') {
    ctx.log('warn', 'reconcile_provider_unknown', {
      accountId: account.account_id,
      day: account.day,
      reason: listed.reason,
    });
    return false;
  }
  const ours = await ctx.db.reconcileWindow(account.account_id, from, to);
  const compared = await compare(
    ctx,
    account.account_id,
    account.day,
    deferExpired,
    ours,
    listed.items,
  );
  result.findings += compared.findings;
  if (compared.transient) {
    ctx.log('info', 'reconcile_deferred_transient', {
      accountId: account.account_id,
      day: account.day,
    });
    return false;
  }
  const marked = await ctx.db.markReconciled(account.account_id, account.claim_token, account.day);
  return marked === 'RECONCILED';
}

interface FindingArgs {
  readonly paymentId?: string | undefined;
  readonly refundId?: string | undefined;
  readonly reference?: string | null | undefined;
  readonly ourState?: string | undefined;
  readonly theirState?: string | undefined;
  readonly ourAmountMinor?: number | undefined;
  readonly theirAmountMinor?: number | undefined;
  readonly currency?: string | undefined;
  readonly theirCurrency?: string | undefined;
  readonly at?: string | undefined;
  readonly count?: number | undefined;
  readonly reason?: string | undefined;
}

interface CompareResult {
  readonly findings: number;
  readonly transient: boolean;
}

async function compare(
  ctx: StepContext,
  accountId: string,
  day: string,
  deferExpired: boolean,
  ours: readonly WindowRow[],
  theirs: readonly ProviderTransaction[],
): Promise<CompareResult> {
  let written = 0;
  let transient = false;

  const finding = async (kind: ReconcileFindingKind, key: string, rest: FindingArgs) => {
    const details: Record<string, string | number> = {};
    if (rest.ourState !== undefined) details.ourState = rest.ourState;
    if (rest.theirState !== undefined) details.theirState = rest.theirState;
    if (rest.ourAmountMinor !== undefined) details.ourAmountMinor = rest.ourAmountMinor;
    if (rest.theirAmountMinor !== undefined) details.theirAmountMinor = rest.theirAmountMinor;
    if (rest.currency !== undefined) details.currency = rest.currency;
    if (rest.theirCurrency !== undefined) details.theirCurrency = rest.theirCurrency;
    if (rest.at !== undefined) details.at = rest.at;
    if (rest.count !== undefined) details.count = rest.count;
    if (rest.reason !== undefined) details.reason = rest.reason;
    const fresh = await ctx.db.recordFinding({
      accountId,
      kind,
      dedupe: `${kind}:${key}`,
      paymentId: rest.paymentId ?? null,
      refundId: rest.refundId ?? null,
      reference: safeReference(rest.reference),
      details,
    });
    if (fresh) written++;
  };

  const payments = ours.filter((row) => row.kind === 'PAYMENT');
  const byRef = new Map<string, WindowRow>();
  for (const row of payments) {
    byRef.set('order:' + row.order_code, row);
    if (row.provider_ref) byRef.set('ref:' + row.provider_ref, row);
  }
  const refunds = new Map(ours.filter((row) => row.kind === 'REFUND').map((row) => [row.id, row]));

  const matchedPayments = new Map<string, ProviderTransaction[]>();
  const matchedRefunds = new Map<string, ProviderTransaction[]>();

  for (const item of theirs) {
    if (item.kind === 'refund') {
      const local = refunds.get(item.refundId);
      if (!local) {
        if (item.state === 'PENDING') {
          if (deferExpired) {
            await finding('PROVIDER_PENDING_STALE', `refund:${accountId}:${item.reference}`, {
              reference: item.reference,
              theirState: item.state,
              theirAmountMinor: item.amountMinor,
              theirCurrency: item.currency,
              at: day,
            });
          } else {
            transient = true;
          }
        } else if (item.state === 'SUCCEEDED') {
          await finding('MISSING_LOCAL', `refund:${accountId}:${item.reference}`, {
            reference: item.reference,
            theirState: item.state,
            theirAmountMinor: item.amountMinor,
            theirCurrency: item.currency,
          });
        }
        continue;
      }
      const list = matchedRefunds.get(local.id) ?? [];
      list.push(item);
      matchedRefunds.set(local.id, list);
      continue;
    }

    const local = byRef.get('ref:' + item.reference) ?? byRef.get('order:' + item.orderCode);
    if (!local) {
      if (item.state === 'PENDING') {
        if (deferExpired) {
          await finding('PROVIDER_PENDING_STALE', `payment:${accountId}:${item.reference}`, {
            reference: item.reference,
            theirState: item.state,
            theirAmountMinor: item.amountMinor,
            theirCurrency: item.currency,
            at: day,
          });
        } else {
          transient = true;
        }
      } else if (item.state === 'CAPTURED') {
        await finding('MISSING_LOCAL', `payment:${accountId}:${item.reference}`, {
          reference: item.reference,
          theirState: item.state,
          theirAmountMinor: item.amountMinor,
          theirCurrency: item.currency,
        });
      }
      continue;
    }
    const list = matchedPayments.get(local.id) ?? [];
    list.push(item);
    matchedPayments.set(local.id, list);
  }

  const checkEntity = async (
    kind: 'payment' | 'refund',
    row: WindowRow,
    items: readonly ProviderTransaction[],
  ) => {
    const success = kind === 'payment' ? 'CAPTURED' : 'SUCCEEDED';
    const subjectId = kind === 'payment' ? { paymentId: row.id } : { refundId: row.id };
    const localSucceeded = row.state === success;
    const localAmount = Number(row.amount_minor);

    if (items.length === 0) {
      if (localSucceeded) {
        await finding('MISSING_PROVIDER', `${kind}:${row.id}`, {
          ...subjectId,
          reference: row.provider_ref,
          ourState: row.state,
          ourAmountMinor: localAmount,
          currency: row.currency,
        });
      }
      return;
    }

    const succeeded = items.filter((item) => item.state === success);
    const pending = items.filter((item) => item.state === 'PENDING');
    const hasPending = pending.length > 0;
    if (hasPending) {
      if (deferExpired) {
        for (const item of pending) {
          await finding('PROVIDER_PENDING_STALE', `${kind}:${accountId}:${item.reference}`, {
            ...subjectId,
            reference: item.reference,
            ourState: row.state,
            theirState: item.state,
            theirAmountMinor: item.amountMinor,
            theirCurrency: item.currency,
            at: day,
          });
        }
      } else {
        transient = true;
      }
    }

    const distinctRefs = new Set(succeeded.map((item) => item.reference));
    if (distinctRefs.size > 1) {
      const sortedRefs = [...distinctRefs].sort();
      await finding('DUPLICATE_PROVIDER_REF', `${kind}:${row.id}`, {
        ...subjectId,
        reference: sortedRefs[0],
        ourState: row.state,
        theirState: success,
        count: distinctRefs.size,
      });
    }

    const firstSucceeded = succeeded[0];
    if (firstSucceeded) {
      const chosen =
        (row.provider_ref ? succeeded.find((item) => item.reference === row.provider_ref) : null) ??
        firstSucceeded;
      if (row.provider_ref && chosen.reference !== row.provider_ref) {
        await finding('REFERENCE_CONFLICT', `${kind}:${row.id}:${chosen.reference}`, {
          ...subjectId,
          reference: chosen.reference,
          ourState: row.state,
          theirState: chosen.state,
          reason: 'PROVIDER_REF_MISMATCH',
        });
      }
      if (!localSucceeded) {
        await finding('STATE_MISMATCH', `${kind}:${row.id}`, {
          ...subjectId,
          reference: chosen.reference,
          ourState: row.state,
          theirState: chosen.state,
        });
      }
      if (chosen.amountMinor === undefined || !chosen.currency) {
        const reason =
          chosen.amountMinor === undefined && !chosen.currency
            ? 'AMOUNT_AND_CURRENCY'
            : chosen.amountMinor === undefined
              ? 'AMOUNT'
              : 'CURRENCY';
        await finding('PROVIDER_DATA_MISSING', `${kind}:${row.id}`, {
          ...subjectId,
          reference: chosen.reference,
          ourState: row.state,
          theirState: chosen.state,
          ourAmountMinor: localAmount,
          theirAmountMinor: chosen.amountMinor,
          currency: row.currency,
          theirCurrency: chosen.currency || undefined,
          reason,
        });
      }
      if (chosen.currency && chosen.currency !== row.currency) {
        await finding('CURRENCY_MISMATCH', `${kind}:${row.id}`, {
          ...subjectId,
          reference: chosen.reference,
          currency: row.currency,
          theirCurrency: chosen.currency,
          ourAmountMinor: localAmount,
          theirAmountMinor: chosen.amountMinor,
        });
      }
      if (chosen.amountMinor !== undefined && chosen.amountMinor !== localAmount) {
        await finding('AMOUNT_MISMATCH', `${kind}:${row.id}`, {
          ...subjectId,
          reference: chosen.reference,
          ourAmountMinor: localAmount,
          theirAmountMinor: chosen.amountMinor,
          currency: row.currency,
          theirCurrency: chosen.currency,
        });
      }
      return;
    }

    // Provider has no succeeded item: defer if any item is still PENDING; otherwise every item is
    // terminal non-success (FAILED / EXPIRED / CANCELLED).
    if (hasPending) return;
    const first = items[0];
    if (localSucceeded && first) {
      await finding('STATE_MISMATCH', `${kind}:${row.id}`, {
        ...subjectId,
        reference: first.reference,
        ourState: row.state,
        theirState: first.state,
      });
    }
  };

  for (const row of payments) {
    await checkEntity('payment', row, matchedPayments.get(row.id) ?? []);
  }
  for (const row of refunds.values()) {
    await checkEntity('refund', row, matchedRefunds.get(row.id) ?? []);
  }

  return { findings: written, transient };
}
