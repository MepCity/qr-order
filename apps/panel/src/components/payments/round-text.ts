'use client';

import { useCallback } from 'react';
import { useI18n } from '../../i18n/context';

/** Names a round in a payment's lists: its number when the API sends one, else a short id. */
export function useRoundText(): (roundId: string | null, roundNumber?: number | null) => string {
  const { i18n } = useI18n();
  return useCallback(
    (roundId, roundNumber) => {
      if (roundId === null) return i18n.t('payments.refundPartUnallocated');
      if (roundNumber !== undefined && roundNumber !== null) {
        return i18n.t('ops.ticket.round', { number: roundNumber });
      }
      return roundId.slice(0, 8);
    },
    [i18n],
  );
}
