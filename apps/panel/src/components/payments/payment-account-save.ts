import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { PaymentAccountDto, PaymentAccountSummaryDto } from '../../lib/payment-types';

/** 409 TRY_AGAIN: another write took the credential version first (docs/api.md, payment account). */
export function isTryAgain(err: unknown): boolean {
  return err instanceof AdminApiError && err.status === 409 && err.code === 'TRY_AGAIN';
}

/** The active account as the API reports it now (null when there is none). */
export async function readAccount(): Promise<PaymentAccountDto | null> {
  return (await apiRequest<PaymentAccountSummaryDto>('/payment-account')).data.account;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Writes the account. On 409 TRY_AGAIN it waits for `Retry-After`, rereads the account (its new
 * version) and writes once more with the same values; any other error, or a second refusal, is
 * thrown to the caller.
 */
export async function saveWithOneRetry<R>(
  put: (active: PaymentAccountDto | null) => Promise<R>,
  active: PaymentAccountDto | null,
  reread: () => Promise<PaymentAccountDto | null>,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<R> {
  try {
    return await put(active);
  } catch (err) {
    if (!isTryAgain(err)) throw err;
    const seconds = err instanceof AdminApiError ? (err.retryAfterSeconds ?? 1) : 1;
    await sleep(Math.min(seconds, 5) * 1000);
    return put(await reread());
  }
}
