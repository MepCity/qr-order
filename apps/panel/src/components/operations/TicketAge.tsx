'use client';

import { useEffect, useState } from 'react';
import { formatAge } from '../../lib/ops-helpers';
import styles from './Operations.module.css';

/**
 * Isolated elapsed-time badge: ticks its own interval so updating ages never re-renders the
 * parent ticket card or station board. Cleans up its timer on unmount.
 */
export function TicketAge({ since }: { readonly since: string }) {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);

  return (
    <time dateTime={since} className={styles.ageTimer} data-testid="ticket-age">
      {formatAge(since, now)}
    </time>
  );
}
