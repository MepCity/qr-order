import { OpenError, decodeEnvelope, open, type ProviderEvent } from '@qr/payments/service';
import {
  defer,
  leaseAllows,
  reportBlocked,
  safeReference,
  unusable,
  unusableEventReason,
  type Lease,
  type StepContext,
} from './context.js';
import type { ClaimedEvent } from './db.js';
import { record } from './payment-step.js';

/**
 * One stored notification (docs/tahsilat.md "Bildirimler"). The hooks endpoint stored it without
 * reading it; here it is opened, its signature verified with the account's credential, and the
 * payment it names asked about: a notification is a hint, the provider's answer to a fetch is
 * what gets recorded (with the event's id, so the outcome can be traced to it). A notification
 * that fails verification changes nothing; it is marked INVALID (its body removed at once) and
 * counted. So is one whose account this service cannot use (decision 59: no adapter, no readable
 * credential): it can never be verified. Every write names the event's claim.
 */
export async function handleEvent(
  ctx: StepContext,
  row: ClaimedEvent,
  lease: Lease,
): Promise<void> {
  if (row.action === 'BLOCKED') return reportBlocked(ctx, row, 'events');
  const eventId = row.event_id;
  if (!eventId) return;
  const fields = { eventId, accountId: row.account_id };
  await ctx.crash('event:claimed', eventId);
  if (!row.body_sealed || row.body_key_version === null)
    return invalid(ctx, row, lease, eventId, 'BODY_PURGED');
  const binding = ctx.accounts.bind(row);
  if (!binding.ok) {
    await unusable(ctx, row, binding);
    return invalid(ctx, row, lease, eventId, unusableEventReason(binding), false);
  }
  let envelope;
  try {
    envelope = decodeEnvelope(
      open(
        ctx.keys,
        row.body_sealed,
        { purpose: 'event', accountId: row.account_id },
        row.body_key_version,
      ),
    );
  } catch (error) {
    if (!(error instanceof OpenError)) throw error;
    return invalid(ctx, row, lease, eventId, 'UNREADABLE');
  }
  if (!envelope) return invalid(ctx, row, lease, eventId, 'MALFORMED');
  const verified = binding.provider.verify(envelope);
  if (verified.kind === 'invalid') return invalid(ctx, row, lease, eventId, verified.reason);
  const event = verified.event;
  const reference = safeReference(event.reference);
  const found =
    (reference ? await ctx.db.findPayment(row.account_id, reference) : null) ??
    (event.orderCode ? await ctx.db.findPayment(row.account_id, event.orderCode) : null);
  if (!found) {
    await ctx.db.recordFinding({
      accountId: row.account_id,
      kind: 'MISSING_LOCAL',
      dedupe: `MISSING_LOCAL:${row.account_id}:${reference ?? eventId}`,
      reference,
      details: { theirState: event.state },
    });
    return processed(ctx, lease, eventId, event, fields);
  }
  if (!leaseAllows(ctx, lease, binding.provider, 'read'))
    return defer(ctx, 'EVENT', eventId, lease, 'LEASE_SHORT');
  const status = await binding.provider.fetch({
    orderCode: found.order_code,
    reference: found.provider_ref ?? reference,
  });
  await ctx.crash('event:called', eventId);
  if (status.kind === 'unknown') {
    // Asked again after its back-off; the notification is not lost.
    ctx.log('warn', 'event_provider_unknown', { ...fields, reason: status.reason });
    return defer(ctx, 'EVENT', eventId, lease, status.reason);
  }
  const claimed = {
    payment_id: found.payment_id,
    account_id: row.account_id,
    provider: row.provider,
    account_mode: row.account_mode,
  };
  const answerReference = status.kind === 'payment' ? safeReference(status.reference) : null;
  if (
    status.kind === 'payment' &&
    (status.orderCode !== found.order_code ||
      answerReference === null ||
      (found.provider_ref !== null && found.provider_ref !== answerReference))
  ) {
    // LOW 8: the answer is about another payment: a finding, nothing recorded from it.
    await ctx.db.recordFinding({
      accountId: row.account_id,
      kind: 'REFERENCE_CONFLICT',
      dedupe: `ANSWER_MISMATCH:${found.payment_id}:${answerReference ?? '-'}`,
      paymentId: found.payment_id,
      reference: answerReference,
      details: { theirState: status.state },
    });
    ctx.log('warn', 'payment_answer_mismatch', { ...fields, paymentId: found.payment_id });
    return processed(ctx, lease, eventId, event, fields);
  }
  if (status.kind === 'payment' && status.state === 'CAPTURED') {
    if (status.amountMinor === undefined || !status.currency) {
      ctx.log('error', 'payment_capture_incomplete', { paymentId: found.payment_id });
      return defer(ctx, 'EVENT', eventId, lease, 'INCOMPLETE');
    }
    await record(
      ctx,
      claimed,
      lease,
      'CAPTURED',
      safeReference(status.reference),
      {
        amountMinor: status.amountMinor,
        currency: status.currency,
        at: status.capturedAt ?? null,
      },
      eventId,
    );
  } else if (status.kind === 'payment' && status.state !== 'PENDING') {
    await record(ctx, claimed, lease, status.state, answerReference, null, eventId);
  } else {
    // The provider does not confirm what the notification claims (still pending, or unknown to
    // it): nothing is recorded from it.
    ctx.log('warn', 'event_not_confirmed', {
      ...fields,
      paymentId: found.payment_id,
      claimed: event.state,
      provider: status.kind === 'payment' ? status.state : 'NOT_FOUND',
    });
  }
  return processed(ctx, lease, eventId, event, fields);
}

async function processed(
  ctx: StepContext,
  lease: Lease,
  eventId: string,
  event: ProviderEvent,
  fields: Readonly<Record<string, string>>,
): Promise<void> {
  const currency = event.currency && /^[A-Z]{3}$/.test(event.currency) ? event.currency : null;
  const amount =
    event.amountMinor !== null && Number.isSafeInteger(event.amountMinor) && event.amountMinor >= 0
      ? event.amountMinor
      : null;
  await ctx.db.markEvent(eventId, 'PROCESSED', lease.token, {
    reference: safeReference(event.reference),
    amountMinor: amount,
    currency,
    status: event.state,
    at: event.occurredAt,
  });
  ctx.log('info', 'event_processed', { ...fields, state: event.state });
}

/**
 * Marks the event INVALID (its sealed body is removed at once; the digest stays). `counted`:
 * whether it counts towards INVALID_EVENTS (a forgery or a malformed body does; an event of an
 * account the service cannot use has its own finding, ACCOUNT_UNUSABLE).
 */
async function invalid(
  ctx: StepContext,
  row: ClaimedEvent,
  lease: Lease,
  eventId: string,
  reason: string,
  counted = true,
) {
  await ctx.db.markEvent(eventId, 'INVALID', lease.token, { invalidReason: reason });
  if (!counted) return;
  const hour = ctx.now().toISOString().slice(0, 13);
  const key = `${row.account_id}:${hour}`;
  const count = (ctx.invalidCounts.get(key) ?? 0) + 1;
  ctx.invalidCounts.set(key, count);
  for (const old of ctx.invalidCounts.keys())
    if (!old.endsWith(hour)) ctx.invalidCounts.delete(old);
  ctx.log('warn', 'event_invalid', { eventId, accountId: row.account_id, reason, count });
  if (count === ctx.invalidEventsThreshold)
    await ctx.db.recordFinding({
      accountId: row.account_id,
      kind: 'INVALID_EVENTS',
      dedupe: `INVALID_EVENTS:${row.account_id}:${hour}`,
      details: { count, at: hour },
    });
}
