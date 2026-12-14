'use client';

import type { GuestRoundStatus } from '@qr/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { I18n } from '../i18n';
import { ApiError } from './cart';
import { fetchGuestRounds, withdrawGuestRound, type GuestRoundDto } from './guestApi';
import { RoundPoller } from './roundPolling';

export interface GuestRoundsState {
  readonly rounds: readonly GuestRoundDto[];
  readonly announcement: string;
  readonly withdrawBusyId: string | null;
  readonly withdrawMessage: string | null;
  readonly refreshNow: () => void;
  readonly withdraw: (roundId: string) => Promise<void>;
  readonly clearWithdrawMessage: () => void;
}

/**
 * Polls the guest's own rounds with `If-None-Match`, announces status changes politely,
 * supports round withdrawal with 409 state refresh, and cleans up timers/listeners on unmount.
 */
export function useGuestRounds({
  code,
  token,
  i18n,
  onSessionEnded,
}: {
  readonly code: string;
  readonly token: string | undefined;
  readonly i18n: I18n;
  readonly onSessionEnded: () => void;
}): GuestRoundsState {
  const [rounds, setRounds] = useState<readonly GuestRoundDto[]>([]);
  const [announcement, setAnnouncement] = useState('');
  const [withdrawBusyId, setWithdrawBusyId] = useState<string | null>(null);
  const [withdrawMessage, setWithdrawMessage] = useState<string | null>(null);

  const pollerRef = useRef<RoundPoller | null>(null);
  const prevStatusRef = useRef<Map<string, GuestRoundStatus>>(new Map());
  const i18nRef = useRef(i18n);
  i18nRef.current = i18n;
  const sessionEndedRef = useRef(onSessionEnded);
  sessionEndedRef.current = onSessionEnded;

  const applyRounds = useCallback((next: readonly GuestRoundDto[]) => {
    const prev = prevStatusRef.current;
    const isInitial = prev.size === 0;
    let latestNotice = '';
    for (const round of next) {
      const oldStatus = prev.get(round.id);
      if (!isInitial && oldStatus && oldStatus !== round.status) {
        const label =
          round.number !== null
            ? i18nRef.current.t('orders.roundNumber', { number: round.number })
            : i18nRef.current.t('orders.roundFallback');
        latestNotice = i18nRef.current.t('orders.statusChanged', {
          round: label,
          status: i18nRef.current.t(`orders.status.${round.status}`),
        });
      }
      prev.set(round.id, round.status);
    }
    setRounds(next);
    if (latestNotice) setAnnouncement(latestNotice);
  }, []);

  useEffect(() => {
    if (!token) {
      setRounds([]);
      prevStatusRef.current.clear();
      return;
    }
    const poller = new RoundPoller({
      fetchRounds: (etag, signal) => fetchGuestRounds(code, token, etag, signal),
      onRounds: applyRounds,
      onSessionEnded: () => {
        setRounds([]);
        prevStatusRef.current.clear();
        setAnnouncement(i18nRef.current.t('orders.sessionEnded'));
        sessionEndedRef.current();
      },
      isHidden: () => (typeof document === 'undefined' ? false : document.hidden),
    });
    pollerRef.current = poller;
    const onVisibility = () => poller.setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      poller.dispose();
      if (pollerRef.current === poller) pollerRef.current = null;
    };
  }, [code, token, applyRounds]);

  const refreshNow = useCallback(() => {
    pollerRef.current?.triggerNow();
  }, []);

  const withdraw = useCallback(
    async (roundId: string) => {
      if (!token || withdrawBusyId) return;
      setWithdrawBusyId(roundId);
      setWithdrawMessage(null);
      try {
        const updated = await withdrawGuestRound(code, token, roundId);
        setRounds((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        prevStatusRef.current.set(updated.id, updated.status);
        pollerRef.current?.triggerNow();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          sessionEndedRef.current();
        } else if (err instanceof ApiError && err.status === 409) {
          setWithdrawMessage(i18nRef.current.t('orders.withdrawTooLate'));
          pollerRef.current?.triggerNow();
        } else {
          setWithdrawMessage(i18nRef.current.t('problem.offline'));
        }
      } finally {
        setWithdrawBusyId(null);
      }
    },
    [code, token, withdrawBusyId],
  );

  return {
    rounds,
    announcement,
    withdrawBusyId,
    withdrawMessage,
    refreshNow,
    withdraw,
    clearWithdrawMessage: () => setWithdrawMessage(null),
  };
}
