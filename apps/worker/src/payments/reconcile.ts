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
 * is compared with ours (reconcile_window). Differences are findings, each once (dedupe key);
 * nothing in the ledger changes here. One account's list call is bounded by the claim's lease;
 * a slow or failing provider delays only its own account, never notifications or payments.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Accounts claimed per round, and rounds per run (a run catches up several days). */
const RECONCILE_BATCH = 5;
const RECONCILE_ROUNDS = 20;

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
  const from = new Date(day - HOUR_MS);
  const to = new Date(day + DAY_MS + HOUR_MS);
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
  result.findings += await compare(ctx, account.account_id, ours, listed.items);
  const marked = await ctx.db.markReconciled(account.account_id, account.claim_token, account.day);
  return marked === 'RECONCILED';
}

async function compare(
  ctx: StepContext,
  accountId: string,
  ours: readonly WindowRow[],
  theirs: readonly ProviderTransaction[],
): Promise<number> {
  let written = 0;
  const finding = async (
    kind: 'MISSING_PROVIDER' | 'MISSING_LOCAL' | 'STATE_MISMATCH',
    key: string,
    rest: {
      paymentId?: string;
      refundId?: string;
      reference?: string | null;
      ourState?: string;
      theirState?: string;
    },
  ) => {
    const details: Record<string, string> = {};
    if (rest.ourState) details.ourState = rest.ourState;
    if (rest.theirState) details.theirState = rest.theirState;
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
  const seenPayments = new Set<string>();
  const seenRefunds = new Set<string>();
  for (const item of theirs) {
    if (item.kind === 'refund') {
      const local = refunds.get(item.refundId);
      if (local) seenRefunds.add(local.id);
      if (item.state !== 'SUCCEEDED') continue;
      if (!local)
        await finding('MISSING_LOCAL', `refund:${accountId}:${item.reference}`, {
          reference: item.reference,
          theirState: item.state,
        });
      else if (local.state !== 'SUCCEEDED')
        await finding('STATE_MISMATCH', `refund:${local.id}:${item.state}`, {
          refundId: local.id,
          reference: item.reference,
          ourState: local.state,
          theirState: item.state,
        });
      continue;
    }
    const local = byRef.get('ref:' + item.reference) ?? byRef.get('order:' + item.orderCode);
    if (local) seenPayments.add(local.id);
    if (item.state !== 'CAPTURED') continue;
    if (!local)
      await finding('MISSING_LOCAL', `payment:${accountId}:${item.reference}`, {
        reference: item.reference,
        theirState: item.state,
      });
    else if (local.state !== 'CAPTURED')
      await finding('STATE_MISMATCH', `payment:${local.id}:${item.state}`, {
        paymentId: local.id,
        reference: item.reference,
        ourState: local.state,
        theirState: item.state,
      });
  }
  for (const row of payments)
    if (row.state === 'CAPTURED' && !seenPayments.has(row.id))
      await finding('MISSING_PROVIDER', `payment:${row.id}`, {
        paymentId: row.id,
        reference: row.provider_ref,
        ourState: row.state,
      });
  for (const row of refunds.values())
    if (row.state === 'SUCCEEDED' && !seenRefunds.has(row.id))
      await finding('MISSING_PROVIDER', `refund:${row.id}`, {
        refundId: row.id,
        reference: row.provider_ref,
        ourState: row.state,
      });
  return written;
}
