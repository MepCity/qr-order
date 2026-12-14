'use client';

import { useEffect, useRef, useState } from 'react';
import { detectNewTicketIds } from '../../lib/ops-helpers';
import { TicketChime } from '../../lib/ops-sound';
import type { TicketCardDto } from '../../lib/ops-types';

/**
 * Tracks newly arrived tickets after the initial board snapshot, highlighting them briefly
 * and playing the optional user-enabled Web Audio chime. Cleans up timers and AudioContext.
 */
export function useNewTicketAlert(tickets: readonly TicketCardDto[] | undefined, resetKey: string) {
  const [soundOn, setSoundOn] = useState(false);
  const [newIds, setNewIds] = useState<ReadonlySet<string>>(() => new Set());
  const chimeRef = useRef<TicketChime | null>(null);
  const seenRef = useRef<Set<string> | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const chime = new TicketChime();
    chimeRef.current = chime;
    const timers = timersRef.current;
    return () => {
      chime.dispose();
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    seenRef.current = null;
    setNewIds(new Set());
  }, [resetKey]);

  useEffect(() => {
    if (!tickets) return;
    if (seenRef.current === null) {
      seenRef.current = new Set(tickets.map((t) => t.id));
      return;
    }
    const added = detectNewTicketIds(seenRef.current, tickets);
    for (const t of tickets) seenRef.current.add(t.id);
    if (added.length === 0) return;
    chimeRef.current?.play();
    setNewIds((prev) => new Set([...prev, ...added]));
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      setNewIds((prev) => {
        const next = new Set(prev);
        for (const id of added) next.delete(id);
        return next;
      });
    }, 4500);
    timersRef.current.add(timer);
  }, [tickets]);

  const toggleSound = () => {
    const ok = chimeRef.current?.setEnabled(!soundOn) ?? false;
    setSoundOn(ok);
  };

  return { soundOn, newIds, toggleSound };
}
