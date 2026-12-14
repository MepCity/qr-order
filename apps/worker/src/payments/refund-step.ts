import {
  defer,
  leaseAllows,
  reportBlocked,
  safeReference,
  unusable,
  type Lease,
  type StepContext,
} from './context.js';
import type { ClaimedRefund, RefundOutcome } from './db.js';

/** PAYMENT_LIMITS.unknownRefundHours (@qr/domain; the worker imports no workspace package). */
const UNKNOWN_REFUND_MS = 24 * 3_600_000;

/**
 * One claimed refund. SEND: the claim already made it SENDING and committed. A send that
 * certainly never left (an open breaker, a refused host or connection, an account this service
 * cannot use, a lease too short for the call) is given back unsent: REQUESTED again after a
 * back-off (ledger.release_refund). One that may have reached the provider is UNKNOWN and never
 * sent again (docs/tahsilat.md "UNKNOWN iade kuralı"); a crash leaves a SENDING refund whose
 * lease runs out, and the next claim turns it UNKNOWN. ASK: the provider is asked, by our refund
 * id, only if its adapter can look refunds up (decision 60); otherwise, or while it cannot answer
 * for a day, the refund waits for staff (REFUND_UNRESOLVED, ledger.resolve_refund).
 */
export async function handleRefund(
  ctx: StepContext,
  row: ClaimedRefund,
  lease: Lease,
): Promise<void> {
  if (row.action === 'BLOCKED') return reportBlocked(ctx, row, 'refunds');
  const { refund_id: refundId, order_code: orderCode, amount_minor: amount, currency } = row;
  if (!refundId || !orderCode || !amount || !currency) return;
  const fields = { refundId, action: row.action, accountId: row.account_id };
  const later = (reason: string) => defer(ctx, 'REFUND', refundId, lease, reason);
  const release = async (reason: string) => {
    const result = await ctx.db.releaseRefund(refundId, lease.token);
    ctx.log('info', 'refund_released', { ...fields, reason, result: result ?? 'MISSING' });
  };
  await ctx.crash('refund:claimed', refundId);
  const binding = ctx.accounts.bind(row);
  if (!binding.ok) {
    await unusable(ctx, row, binding);
    return row.action === 'SEND' ? release(binding.reason) : later(binding.reason);
  }
  const { adapter, provider } = binding;
  const payment = { orderCode, reference: row.payment_ref };
  if (row.action === 'SEND') {
    if (!leaseAllows(ctx, lease, provider, 'write')) return release('LEASE_SHORT');
    const sent = await provider.refund({
      payment,
      refundId,
      amountMinor: Number(amount),
      currency,
    });
    await ctx.crash('refund:called', refundId);
    if (sent.kind === 'succeeded')
      return complete(ctx, lease, refundId, 'SUCCEEDED', sent.reference, fields);
    if (sent.kind === 'failed') return complete(ctx, lease, refundId, 'FAILED', null, fields);
    if (sent.kind === 'not_sent') return release(sent.reason);
    ctx.log('warn', 'refund_provider_unknown', { ...fields, reason: sent.reason });
    return complete(ctx, lease, refundId, 'UNKNOWN', null, fields);
  }
  if (!adapter.capabilities.refundLookup) return unresolved(ctx, row, lease, 'NO_LOOKUP');
  if (!leaseAllows(ctx, lease, provider, 'read')) return later('LEASE_SHORT');
  const status = await provider.fetchRefund({
    refundId,
    reference: row.provider_ref,
    payment,
  });
  await ctx.crash('refund:called', refundId);
  if (status.kind === 'succeeded') {
    const reference = safeReference(status.reference);
    // LOW 8: the answer names this refund (and its reference, if we know one).
    if (
      status.refundId !== refundId ||
      reference === null ||
      (row.provider_ref !== null && row.provider_ref !== reference)
    ) {
      await ctx.db.recordFinding({
        accountId: row.account_id,
        kind: 'REFERENCE_CONFLICT',
        dedupe: `REFUND_ANSWER_MISMATCH:${refundId}:${reference ?? '-'}`,
        paymentId: row.payment_id,
        refundId,
        reference,
        details: { theirState: 'SUCCEEDED' },
      });
      ctx.log('warn', 'refund_answer_mismatch', fields);
      return later('MISMATCH');
    }
    return complete(ctx, lease, refundId, 'SUCCEEDED', reference, fields);
  }
  if (status.kind === 'failed') return complete(ctx, lease, refundId, 'FAILED', null, fields);
  if (status.kind === 'not_found') return complete(ctx, lease, refundId, 'NOT_FOUND', null, fields);
  // Pending, or no answer: asked again after its back-off; a lookup that fails for a day leaves
  // the refund to staff.
  ctx.log('info', 'refund_waiting', {
    ...fields,
    reason: status.kind === 'unknown' ? status.reason : 'pending',
  });
  const sent = row.sent_at?.getTime() ?? ctx.now().getTime();
  if (status.kind === 'unknown' && ctx.now().getTime() - sent >= UNKNOWN_REFUND_MS)
    return unresolved(ctx, row, lease, 'LOOKUP_FAILING');
  return later(status.kind === 'unknown' ? status.reason : 'PENDING');
}

/**
 * Decision 60: an UNKNOWN refund the service cannot settle. One REFUND_UNRESOLVED finding; staff
 * check with the provider and settle it (ledger.resolve_refund). It is still asked about after
 * its back-off (at most every ten minutes), in case the provider's lookup comes back.
 */
async function unresolved(ctx: StepContext, row: ClaimedRefund, lease: Lease, reason: string) {
  const refundId = row.refund_id ?? '';
  const fresh = await ctx.db.recordFinding({
    accountId: row.account_id,
    kind: 'REFUND_UNRESOLVED',
    dedupe: `REFUND_UNRESOLVED:${refundId}`,
    paymentId: row.payment_id,
    refundId,
    details: { ourState: 'UNKNOWN', reason },
  });
  if (fresh) ctx.log('warn', 'refund_unresolved', { refundId, accountId: row.account_id, reason });
  return defer(ctx, 'REFUND', refundId, lease, reason);
}

async function complete(
  ctx: StepContext,
  lease: Lease,
  refundId: string,
  outcome: RefundOutcome,
  reference: string | null,
  fields: Readonly<Record<string, string>>,
): Promise<void> {
  const result = await ctx.db.completeRefund(
    refundId,
    outcome,
    safeReference(reference),
    lease.token,
  );
  ctx.log('info', 'refund_recorded', {
    ...fields,
    outcome,
    result: typeof result?.result === 'string' ? result.result : 'MISSING',
    retry: typeof result?.retryId === 'string',
  });
}
