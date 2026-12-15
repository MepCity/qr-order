import { InjectedCrash, leaseAllows, unusable, type Lease, type StepContext } from './context.js';
import type { ClaimedPayment } from './db.js';
import { applyStatus, sameOrder, type Claimed } from './payment-step.js';

/**
 * A payment that ended unpaid at a provider whose sessions outlive their end (the adapter's
 * sessionOutlivesMs, ledger.payments.recheck_at, 0014), handed out once that lifetime is over
 * (action RECHECK): the service asks the provider once more.
 *   - CAPTURED (complete, about this payment): recorded as any late capture (applyStatus);
 *   - any other definite answer (failed, still pending after the session's lifetime, not
 *     found): nothing changes but recheck_at, which is cleared (end_recheck SETTLED);
 *   - anything else: the usual back-off, asked again; after 24 hours one
 *     PROVIDER_RECHECK_UNRESOLVED finding (end_recheck UNKNOWN).
 * A payment is never recorded as paid or unpaid here without the provider's definite word.
 */
export async function handleRecheck(
  ctx: StepContext,
  row: ClaimedPayment,
  lease: Lease,
): Promise<void> {
  if (
    !row.payment_id ||
    !row.order_code ||
    !row.return_code ||
    !row.amount_minor ||
    !row.currency ||
    !row.expires_at
  )
    return;
  const claimed = row as Claimed;
  const fields = { paymentId: claimed.payment_id, accountId: claimed.account_id };
  const end = async (answer: 'SETTLED' | 'UNKNOWN', reason: string) => {
    const result = await ctx.db.endRecheck(claimed.payment_id, answer, lease.token);
    ctx.log(result === 'UNRESOLVED' ? 'warn' : 'info', 'payment_rechecked', {
      ...fields,
      answer,
      reason,
      result: result ?? 'MISSING',
    });
  };
  try {
    await ctx.crash('payment:claimed', claimed.payment_id);
    const binding = ctx.accounts.bind(claimed);
    if (!binding.ok) {
      await unusable(ctx, claimed, binding);
      return end('UNKNOWN', binding.reason);
    }
    const { provider } = binding;
    if (!leaseAllows(ctx, lease, provider, 'read')) return end('UNKNOWN', 'LEASE_SHORT');
    const status = await provider.fetch({
      orderCode: claimed.order_code,
      reference: claimed.provider_ref,
    });
    await ctx.crash('payment:called', claimed.payment_id);
    if (status.kind === 'unknown') return end('UNKNOWN', status.reason);
    if (status.kind === 'payment' && !(await sameOrder(ctx, claimed, status)))
      return end('UNKNOWN', 'MISMATCH');
    if (status.kind === 'payment' && status.state === 'CAPTURED') {
      if (status.amountMinor === undefined || !status.currency) return end('UNKNOWN', 'INCOMPLETE');
      // The late-capture path of record_outcome; the capture clears recheck_at (payments_guard).
      return applyStatus(ctx, claimed, lease, status, null);
    }
    return end('SETTLED', status.kind === 'payment' ? status.state : 'NOT_FOUND');
  } catch (error) {
    if (error instanceof InjectedCrash) throw error;
    // Not left to the service's recovery (defer_claim does nothing for an ended payment): the
    // recheck is deferred with its back-off and, after 24 hours, given up (end_recheck).
    ctx.log('warn', 'payment_recheck_failed', {
      ...fields,
      error: error instanceof Error ? error.name : 'unknown',
    });
    return end('UNKNOWN', 'ERROR');
  }
}
