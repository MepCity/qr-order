import { describe, expect, it } from 'vitest';
import type { AdminPaymentDto } from '../../lib/payment-types';
import { appendRows, paymentsListPath } from './use-payments-list';

const row = (id: string) => ({ id }) as AdminPaymentDto;

describe('payments list', () => {
  it('omits the day to ask for the branch’s current business day', () => {
    expect(paymentsListPath('b 1', { day: null, state: '', limit: 50 })).toBe(
      '/branches/b%201/payments?limit=50',
    );
    expect(
      paymentsListPath('b1', { day: '2026-04-10', state: 'CAPTURED', cursor: 'c', limit: 20 }),
    ).toBe('/branches/b1/payments?day=2026-04-10&state=CAPTURED&cursor=c&limit=20');
  });

  it('appends a page without repeating rows that moved down', () => {
    expect(appendRows([row('a'), row('b')], [row('b'), row('c')]).map((p) => p.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });
});
