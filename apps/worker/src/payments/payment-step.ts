import type { Bound } from './accounts.js';
import {
  OpenError,
  open,
  type BoundProvider,
  type BuyerField,
  type ProviderAdapter,
  type ProviderPayment,
  type StatusResult,
} from '@qr/payments/service';
import {
  defer,
  leaseAllows,
  pgError,
  reportBlocked,
  safeReference,
  unusable,
  type Lease,
  type StepContext,
} from './context.js';
import { STALE, type ClaimedPayment, type PaymentOutcome } from './db.js';

/**
 * One claimed payment (docs/tahsilat.md "Ödeme hizmeti için kurallar"): the claim has committed,
 * the provider is called outside any transaction, and what it said is recorded in a transaction
 * of its own, naming the claim (a lapsed holder's write is STALE and changes nothing). An answer
 * that is not definite records nothing and the payment waits its back-off (defer); a call the
 * lease would not cover is not made.
 */

/** The provider's session ends two minutes before ours, so its outcome lands within our bound. */
const SESSION_MARGIN_MS = 2 * 60_000;

export type Claimed = ClaimedPayment & {
  readonly payment_id: string;
  readonly order_code: string;
  readonly return_code: string;
  readonly amount_minor: string;
  readonly currency: string;
  readonly expires_at: Date;
};

export async function handlePayment(
  ctx: StepContext,
  row: ClaimedPayment,
  lease: Lease,
): Promise<void> {
  if (row.action === 'BLOCKED') return reportBlocked(ctx, row, 'payments');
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
  const fields = {
    paymentId: claimed.payment_id,
    action: claimed.action,
    accountId: claimed.account_id,
  };
  const later = (reason: string) => defer(ctx, 'PAYMENT', claimed.payment_id, lease, reason);
  await ctx.crash('payment:claimed', claimed.payment_id);
  if (claimed.action === 'EXPIRE') {
    await record(ctx, claimed, lease, 'EXPIRED', null);
    return;
  }
  const binding = ctx.accounts.bind(claimed);
  if (!binding.ok) {
    await unusable(ctx, claimed, binding);
    // Decision 59: a session never opened cannot be opened by this service: the payment fails
    // (its prepaid round is rejected). One that may exist at the provider waits for the account.
    if (claimed.action === 'OPEN') {
      await record(ctx, claimed, lease, 'FAILED', null);
      return;
    }
    return later(binding.reason);
  }
  const { adapter, provider } = binding;
  if (claimed.action === 'OPEN') return openSession(ctx, claimed, lease, binding);
  if (!leaseAllows(ctx, lease, provider, 'read')) return later('LEASE_SHORT');
  const status = await provider.fetch({
    orderCode: claimed.order_code,
    reference: claimed.provider_ref,
  });
  await ctx.crash('payment:called', claimed.payment_id);
  if (status.kind === 'unknown') {
    ctx.log('warn', 'payment_provider_unknown', { ...fields, reason: status.reason });
    return later(status.reason);
  }
  if (status.kind === 'payment' && !(await sameOrder(ctx, claimed, status)))
    return later('MISMATCH');
  if (claimed.action === 'CANCEL')
    return cancelPayment(ctx, claimed, lease, provider, status, adapter);
  // ASK: an attempted CREATED payment (the start may or may not have reached the provider), a
  // PENDING one past its expiry, or one whose guest asked for a check on the return page.
  if (status.kind === 'payment' && status.state !== 'PENDING')
    return applyStatus(ctx, claimed, lease, status, null);
  const expired = claimed.expires_at.getTime() <= ctx.now().getTime();
  if (claimed.state === 'CREATED' && !expired && adapter.capabilities.resumeSession)
    return openSession(ctx, claimed, lease, binding);
  if (claimed.state === 'CREATED' && expired && status.kind === 'not_found')
    return void (await record(ctx, claimed, lease, 'EXPIRED', null));
  if (
    claimed.state === 'PENDING' &&
    expired &&
    status.kind === 'not_found' &&
    claimed.provider_ref !== null &&
    adapter.sessionOutlivesMs !== null
  )
    // The session cannot be closed: ours ends at our expiry, and the provider is asked once more
    // after the session's lifetime (recheck_at; the late capture path).
    return void (await record(ctx, claimed, lease, 'EXPIRED', claimed.provider_ref));
  if (status.kind === 'payment' && expired && adapter.capabilities.cancel) {
    // Still open at the provider past our expiry: close it, then it is expired for us too.
    if (!leaseAllows(ctx, lease, provider, 'write')) return later('LEASE_SHORT');
    const cancelled = await provider.cancel({
      orderCode: claimed.order_code,
      reference: claimed.provider_ref,
    });
    if (cancelled.kind === 'cancelled')
      return void (await record(ctx, claimed, lease, 'EXPIRED', status.reference));
    if (cancelled.kind === 'not_cancellable' && (await sameOrder(ctx, claimed, cancelled.status)))
      return applyStatus(ctx, claimed, lease, cancelled.status, null);
  }
  ctx.log('info', 'payment_waiting', {
    ...fields,
    state: status.kind === 'payment' ? status.state : 'NOT_FOUND',
  });
  return later('WAITING');
}

/**
 * LOW 8: what the provider answered is about this payment: our order code, and the reference we
 * know (if any). Otherwise a REFERENCE_CONFLICT finding, and nothing is recorded from it.
 */
export async function sameOrder(
  ctx: StepContext,
  claimed: Claimed,
  status: ProviderPayment,
): Promise<boolean> {
  const reference = safeReference(status.reference);
  if (
    status.orderCode === claimed.order_code &&
    reference !== null &&
    (claimed.provider_ref === null || claimed.provider_ref === reference)
  )
    return true;
  await ctx.db.recordFinding({
    accountId: claimed.account_id,
    kind: 'REFERENCE_CONFLICT',
    dedupe: `ANSWER_MISMATCH:${claimed.payment_id}:${reference ?? '-'}`,
    paymentId: claimed.payment_id,
    reference,
    details: { theirState: status.state },
  });
  ctx.log('warn', 'payment_answer_mismatch', {
    paymentId: claimed.payment_id,
    accountId: claimed.account_id,
  });
  return false;
}

async function openSession(
  ctx: StepContext,
  claimed: Claimed,
  lease: Lease,
  binding: Bound,
): Promise<void> {
  const { adapter, provider } = binding;
  const fields = { paymentId: claimed.payment_id, accountId: claimed.account_id };
  const later = (reason: string) => defer(ctx, 'PAYMENT', claimed.payment_id, lease, reason);
  const buyer = openBuyer(ctx, claimed, binding.buyerFields);
  if (buyer === null) {
    // The fields the provider requires can never be read: the payment cannot start.
    ctx.log('warn', 'payment_buyer_unreadable', fields);
    await record(ctx, claimed, lease, 'FAILED', null);
    return;
  }
  if (!leaseAllows(ctx, lease, provider, 'write')) return later('LEASE_SHORT');
  const started = await provider.start({
    orderCode: claimed.order_code,
    amountMinor: Number(claimed.amount_minor),
    currency: claimed.currency,
    returnUrl: `${ctx.returnBase}/odeme/${claimed.return_code}`,
    notifyUrl: `${ctx.hookBase}/v1/hooks/payments/${claimed.account_id}`,
    sessionExpiresAt: new Date(claimed.expires_at.getTime() - SESSION_MARGIN_MS),
    buyer,
  });
  await ctx.crash('payment:called', claimed.payment_id);
  if (started.kind === 'unknown' || started.kind === 'not_sent') {
    ctx.log('warn', 'payment_provider_unknown', {
      ...fields,
      action: 'OPEN',
      reason: started.reason,
      sent: started.kind === 'unknown',
    });
    // Asked about (ASK) after the back-off: the claim counted the attempt.
    return later(started.reason);
  }
  if (started.kind === 'refused') {
    ctx.log('warn', 'payment_refused', { ...fields, code: started.code.slice(0, 40) });
    await record(ctx, claimed, lease, 'FAILED', null);
    return;
  }
  const reference = safeReference(started.reference);
  if (!reference) {
    ctx.log('error', 'payment_reference_invalid', fields);
    return later('REFERENCE_INVALID');
  }
  const result = await ctx.db.markSessionOpened(
    claimed.payment_id,
    reference,
    started.redirect,
    lease.token,
  );
  const outcome = typeof result?.result === 'string' ? result.result : 'MISSING';
  ctx.log(
    outcome === 'OPENED' || outcome === 'UNCHANGED' || outcome === 'ENDED' ? 'info' : 'warn',
    'payment_opened',
    { ...fields, result: outcome },
  );
  // The guest gave up while the session was being opened: close it where the provider can.
  // OPENED_ELSEWHERE (another holder's session is the payment's) closes nothing: the provider
  // knows both sessions by the same order code.
  if (
    outcome === 'ENDED' &&
    adapter.capabilities.cancel &&
    leaseAllows(ctx, lease, provider, 'write')
  )
    await provider.cancel({ orderCode: claimed.order_code, reference });
  if (outcome === 'REFERENCE_CONFLICT') return later('REFERENCE_CONFLICT');
}

/**
 * The buyer fields the account's credential requires, opened (sealed for this tenant and this
 * payment's request key); {} when it requires none; null if unreadable.
 */
function openBuyer(ctx: StepContext, claimed: Claimed, fields: readonly BuyerField[]) {
  if (fields.length === 0) return {};
  if (!claimed.buyer_sealed || claimed.buyer_key_version === null || !claimed.request_key)
    return null;
  try {
    const text = open(
      ctx.keys,
      claimed.buyer_sealed,
      { purpose: 'buyer', tenantId: claimed.tenant_id, requestKey: claimed.request_key },
      claimed.buyer_key_version,
    ).toString('utf8');
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const buyer: Record<string, string> = {};
    for (const field of fields) {
      const value = (parsed as Record<string, unknown>)[field];
      if (typeof value !== 'string' || value === '') return null;
      buyer[field] = value;
    }
    return buyer;
  } catch (error) {
    if (error instanceof OpenError || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function cancelPayment(
  ctx: StepContext,
  claimed: Claimed,
  lease: Lease,
  provider: BoundProvider,
  status: Exclude<StatusResult, { kind: 'unknown' }>,
  adapter: ProviderAdapter,
): Promise<void> {
  const later = (reason: string) => defer(ctx, 'PAYMENT', claimed.payment_id, lease, reason);
  if (status.kind === 'not_found')
    return void (await record(ctx, claimed, lease, 'CANCELLED', null));
  if (status.state !== 'PENDING') return applyStatus(ctx, claimed, lease, status, 'CANCELLED');
  // Without a way to close the session, it ends by itself (our expiry less two minutes).
  if (!adapter.capabilities.cancel) return later('WAITING');
  if (!leaseAllows(ctx, lease, provider, 'write')) return later('LEASE_SHORT');
  const cancelled = await provider.cancel({
    orderCode: claimed.order_code,
    reference: claimed.provider_ref,
  });
  if (cancelled.kind === 'cancelled' || cancelled.kind === 'not_found')
    return void (await record(ctx, claimed, lease, 'CANCELLED', status.reference));
  if (cancelled.kind === 'not_cancellable') {
    if (!(await sameOrder(ctx, claimed, cancelled.status))) return later('MISMATCH');
    return applyStatus(ctx, claimed, lease, cancelled.status, 'CANCELLED');
  }
  ctx.log('warn', 'payment_provider_unknown', {
    paymentId: claimed.payment_id,
    action: 'CANCEL',
    reason: cancelled.reason,
  });
  return later(cancelled.reason);
}

/**
 * Records a definite provider state. `unpaid`: what an ended unpaid payment is recorded as
 * (CANCELLED when the guest asked to give up), otherwise the provider's own word.
 */
export async function applyStatus(
  ctx: StepContext,
  claimed: Claimed,
  lease: Lease,
  status: ProviderPayment,
  unpaid: PaymentOutcome | null,
): Promise<void> {
  const reference = safeReference(status.reference);
  if (status.state === 'PENDING')
    return defer(ctx, 'PAYMENT', claimed.payment_id, lease, 'WAITING');
  if (status.state === 'CAPTURED') {
    if (status.amountMinor === undefined || !status.currency) {
      ctx.log('error', 'payment_capture_incomplete', { paymentId: claimed.payment_id });
      return defer(ctx, 'PAYMENT', claimed.payment_id, lease, 'INCOMPLETE');
    }
    await record(ctx, claimed, lease, 'CAPTURED', reference, {
      amountMinor: status.amountMinor,
      currency: status.currency,
      at: status.capturedAt ?? null,
    });
    return;
  }
  await record(ctx, claimed, lease, unpaid ?? status.state, reference);
}

/**
 * record_outcome, naming the claim: the payment's (`lease`), or the event's when `event` is
 * given. A CANCELLED the database refuses (no cancel was asked) is recorded FAILED.
 */
export async function record(
  ctx: StepContext,
  claimed: {
    readonly payment_id: string;
    readonly account_id: string;
    readonly provider: string;
    readonly account_mode: string;
  },
  lease: Lease,
  outcome: PaymentOutcome,
  reference: string | null,
  capture: { amountMinor: number; currency: string; at: Date | null } | null = null,
  event: string | null = null,
): Promise<string> {
  // A session the provider cannot close may still be paid after an unpaid end: asked again.
  const recheckMs =
    outcome === 'CAPTURED'
      ? null
      : ctx.accounts.sessionOutlivesMs(claimed.provider, claimed.account_mode);
  let result;
  try {
    result = await ctx.db.recordOutcome(
      claimed.payment_id,
      outcome,
      reference,
      capture,
      event,
      lease.token,
      recheckMs,
    );
  } catch (error) {
    const { code, constraint } = pgError(error);
    if (outcome !== 'CANCELLED' || code !== '22023' || constraint !== 'payments_outcome')
      throw error;
    result = await ctx.db.recordOutcome(
      claimed.payment_id,
      'FAILED',
      reference,
      capture,
      event,
      lease.token,
      recheckMs,
    );
  }
  const name = typeof result?.result === 'string' ? result.result : 'MISSING';
  ctx.log(name.startsWith('REFERENCE') || name === STALE ? 'warn' : 'info', 'payment_recorded', {
    paymentId: claimed.payment_id,
    accountId: claimed.account_id,
    outcome,
    result: name,
    mismatch: typeof result?.mismatch === 'string' ? result.mismatch : null,
    event: event !== null,
  });
  return name;
}
