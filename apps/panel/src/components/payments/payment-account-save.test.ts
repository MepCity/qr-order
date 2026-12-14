import { describe, expect, it } from 'vitest';
import { AdminApiError } from '../../lib/errors';
import type { PaymentAccountDto } from '../../lib/payment-types';
import { saveWithOneRetry } from './payment-account-save';

const account = (version: number) => ({ id: 'a1', version }) as PaymentAccountDto;
const noSleep = () => Promise.resolve();

describe('payment account save', () => {
  it('rereads the account and resubmits once with the same values after 409 TRY_AGAIN', async () => {
    const versions: (number | null)[] = [];
    const slept: number[] = [];
    const result = await saveWithOneRetry(
      (active) => {
        versions.push(active?.version ?? null);
        if (versions.length === 1) {
          return Promise.reject(new AdminApiError(409, 'TRY_AGAIN', undefined, 1));
        }
        return Promise.resolve('saved');
      },
      account(3),
      () => Promise.resolve(account(4)),
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    expect(result).toBe('saved');
    expect(versions).toEqual([3, 4]);
    expect(slept).toEqual([1000]);
  });

  it('gives up after the second refusal and never retries other errors', async () => {
    let calls = 0;
    await expect(
      saveWithOneRetry(
        () => {
          calls++;
          return Promise.reject(new AdminApiError(409, 'TRY_AGAIN'));
        },
        null,
        () => Promise.resolve(account(1)),
        noSleep,
      ),
    ).rejects.toMatchObject({ code: 'TRY_AGAIN' });
    expect(calls).toBe(2);

    calls = 0;
    await expect(
      saveWithOneRetry(
        () => {
          calls++;
          return Promise.reject(new AdminApiError(412, 'VERSION_MISMATCH'));
        },
        account(1),
        () => Promise.resolve(account(2)),
        noSleep,
      ),
    ).rejects.toMatchObject({ status: 412 });
    expect(calls).toBe(1);
  });
});
