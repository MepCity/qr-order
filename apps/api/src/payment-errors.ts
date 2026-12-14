import { PAYMENT_ERRORS, type PaymentErrorCode } from '@qr/domain';
import { ApiError } from './errors.js';

/** Retry-After seconds of the payment answers a client may simply repeat later. */
const RETRY_AFTER: Partial<Record<PaymentErrorCode, number>> = {
  TRY_AGAIN: 1,
  PAYMENT_LIMIT: 60,
};

/**
 * The one mapping of a payment constraint name (`PAYMENT_ERRORS`, docs/tahsilat.md "Hata
 * eşlemesi") to its API answer, for the guest and the staff API alike; undefined for any other
 * name. A fresh error each time: answers are never shared objects.
 */
export function paymentApiError(constraint: string): ApiError | undefined {
  const entry = PAYMENT_ERRORS[constraint];
  if (!entry) return undefined;
  return new ApiError(entry.status, entry.code, undefined, RETRY_AFTER[entry.code]);
}

/** Every payment constraint with its answer, for tables of known constraints. */
export function paymentApiErrors(): Readonly<Record<string, ApiError>> {
  const answers: Record<string, ApiError> = {};
  for (const name of Object.keys(PAYMENT_ERRORS)) {
    const answer = paymentApiError(name);
    if (answer) answers[name] = answer;
  }
  return answers;
}
