import { describe, expect, it } from 'vitest';
import type { GuestCallStatus } from './guestApi';
import { chipsFromServer } from './useWaiterCall';

const call = (kind: 'WAITER' | 'BILL', state: 'OPEN' | 'ACKNOWLEDGED'): GuestCallStatus => ({
  id: kind + '-1',
  version: state === 'OPEN' ? 1 : 2,
  kind,
  state,
  createdAt: '2026-12-14T10:00:00.000Z',
  acknowledgedAt: state === 'OPEN' ? null : '2026-12-14T10:01:00.000Z',
});

describe('waiter call chips from the table calls', () => {
  it('shows each open or seen call by kind, and nothing once the server lists none', () => {
    expect(chipsFromServer([call('WAITER', 'ACKNOWLEDGED'), call('BILL', 'OPEN')])).toEqual({
      WAITER: call('WAITER', 'ACKNOWLEDGED'),
      BILL: call('BILL', 'OPEN'),
    });
    // Done or withdrawn calls are not listed: their chips go.
    expect(chipsFromServer([])).toEqual({});
  });
});
