import type { NotSent, RefundInput, RefundResult } from '../provider.js';
import { reply, unknownOf, unsentOf, writeFailure, type IyzicoClient } from './client.js';
import { classifyRetrieve } from './mapping.js';
import {
  IYZICO_PATHS,
  errorCode,
  minorToDecimal,
  money,
  signatureMatches,
  signedNumber,
  str,
  text,
} from './protocol.js';
import { refundReference, reportedPayments } from './reporting.js';

/** iyzico's "end of day required": a same-day refund the bank cannot take yet (contract 7). */
export const END_OF_DAY_REQUIRED = '10223';

interface Paid {
  readonly paymentId: string;
  readonly paidMinor: number | null;
}

const PAYMENT_ID = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * The payment's iyzico id (a refund needs it; our reference is the form's token), by a safe
 * read: retrieve by token, or reporting by order code when there is no token and reporting is
 * on. Nothing is written yet, so any failure is not_sent: the refund is given back unsent.
 */
async function paidPayment(
  client: IyzicoClient,
  input: RefundInput,
  reporting: boolean,
): Promise<Paid | NotSent> {
  const { orderCode, reference } = input.payment;
  if (reference === null) {
    if (!reporting) return { kind: 'not_sent', reason: 'unavailable' };
    // One attempt, as the retrieve below: the refund's worst case counts single attempts.
    const payments = await reportedPayments(client, orderCode, false);
    if (!Array.isArray(payments)) return { kind: 'not_sent', reason: payments.reason };
    const captured = payments.filter((payment) => payment.state === 'CAPTURED');
    const only = captured[0];
    if (captured.length !== 1 || !only) return { kind: 'not_sent', reason: 'malformed' };
    return { paymentId: only.paymentId, paidMinor: only.paidMinor };
  }
  // One attempt: the refund's worst case stays within one read's (worstCaseMs).
  const result = await client.post(
    IYZICO_PATHS.retrieve,
    { locale: 'tr', conversationId: orderCode, token: reference },
    false,
  );
  const answer = reply(result);
  if (!answer.ok) return { kind: 'not_sent', reason: unknownOf(answer.result).reason };
  const verdict = classifyRetrieve(
    answer.json,
    { orderCode, token: reference },
    client.credential.secretKey,
  );
  const paymentId = text(answer.json.paymentId);
  if (
    verdict.kind !== 'payment' ||
    verdict.payment.state !== 'CAPTURED' ||
    paymentId === null ||
    !PAYMENT_ID.test(paymentId)
  )
    return { kind: 'not_sent', reason: 'malformed' };
  return { paymentId, paidMinor: money(answer.json.paidPrice) };
}

/**
 * A refund (contract section 7): the payment's id first (a safe read), then refund v2 by amount.
 * iyzico has no idempotency key; a write whose outcome is not known is `unknown` and never
 * repeated here (the service never repeats it either). On a same-day "end of day required"
 * (10223) for the whole paid amount, the payment is cancelled instead (no partial cancel exists).
 */
export async function refund(
  client: IyzicoClient,
  input: RefundInput,
  reporting: boolean,
): Promise<RefundResult> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
    return { kind: 'failed', code: 'AMOUNT_OUT_OF_RANGE' };
  const paid = await paidPayment(client, input, reporting);
  if ('kind' in paid) return paid;
  const price = minorToDecimal(input.amountMinor);
  const result = await client.post(
    IYZICO_PATHS.refund,
    {
      locale: 'tr',
      conversationId: input.refundId,
      paymentId: paid.paymentId,
      price,
      currency: input.currency,
    },
    false,
  );
  const answer = reply(result);
  if (!answer.ok) return unsentOf(answer.result);
  const json = answer.json;
  const reference = refundReference(paid.paymentId, input.refundId);
  if (answer.status === 'success') {
    if (
      text(json.paymentId) !== paid.paymentId ||
      (json.conversationId !== undefined && json.conversationId !== input.refundId) ||
      (json.price !== undefined && money(json.price) !== input.amountMinor)
    )
      return { kind: 'unknown', reason: 'malformed' };
    if (json.signature !== undefined && json.signature !== null) {
      const parts = [
        text(json.paymentId) ?? '',
        signedNumber(json.price),
        str(json.currency) ?? '',
        str(json.conversationId) ?? '',
      ];
      if (
        parts.some((part) => part === null) ||
        !signatureMatches(client.credential.secretKey, parts as string[], json.signature)
      )
        return { kind: 'unknown', reason: 'malformed' };
    }
    return { kind: 'succeeded', reference };
  }
  const failure = writeFailure(answer);
  if (failure.kind === 'unknown') return failure;
  if (errorCode(json.errorCode) === END_OF_DAY_REQUIRED && paid.paidMinor === input.amountMinor)
    return cancelPayment(client, input, paid.paymentId, reference);
  return failure;
}

/**
 * The whole payment cancelled in place of a same-day refund of all of it. Success only when what
 * the answer names (paymentId, conversationId, price) is this payment, this refund id and the
 * paid amount; a failure only as writeFailure proves it; anything else unknown.
 */
async function cancelPayment(
  client: IyzicoClient,
  input: RefundInput,
  paymentId: string,
  reference: string,
): Promise<RefundResult> {
  const answer = reply(
    await client.post(
      IYZICO_PATHS.cancel,
      { locale: 'tr', conversationId: input.refundId, paymentId },
      false,
    ),
  );
  if (!answer.ok) return unsentOf(answer.result);
  if (answer.status === 'failure') return writeFailure(answer);
  const json = answer.json;
  if (
    (json.paymentId !== undefined && text(json.paymentId) !== paymentId) ||
    (json.conversationId !== undefined && json.conversationId !== input.refundId) ||
    (json.price !== undefined && money(json.price) !== input.amountMinor)
  )
    return { kind: 'unknown', reason: 'malformed' };
  return { kind: 'succeeded', reference };
}
