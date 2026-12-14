'use client';

import { formatAge } from '../../lib/ops-helpers';
import { useNow } from '../../lib/ticker';
import styles from './Operations.module.css';

/**
 * Elapsed-time badge. Every badge reads the one shared clock (lib/ticker.ts): a single interval
 * per page, paused while the tab is hidden, instead of one interval per ticket card. Only the
 * badges re-render on a tick, never the card or the board.
 */
export function TicketAge({ since }: { readonly since: string }) {
  const now = useNow();
  return (
    <time dateTime={since} className={styles.ageTimer} data-testid="ticket-age">
      {formatAge(since, now)}
    </time>
  );
}
