'use client';

import type { CallKind } from '@qr/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { I18n } from '../i18n';
import { ApiError, openGuest } from './cart';
import { GuestOpError, createGuestCall, withdrawGuestCall, type GuestCallStatus } from './guestApi';

export type CallChips = Readonly<Partial<Record<CallKind, GuestCallStatus>>>;

/** The chips the server's list of the table's open or acknowledged calls shows. */
export function chipsFromServer(calls: readonly GuestCallStatus[]): CallChips {
  const chips: Partial<Record<CallKind, GuestCallStatus>> = {};
  for (const call of calls) chips[call.kind] = call;
  return chips;
}

export interface WaiterCallState {
  readonly calls: CallChips;
  readonly busyKind: CallKind | null;
  readonly notice: string | null;
  readonly callStaff: (kind: CallKind) => Promise<void>;
  readonly withdrawCall: (kind: CallKind) => Promise<void>;
}

/**
 * Manages WAITER and BILL calls for the current point. Double-tap safe via a synchronous lock,
 * opens a guest session on demand, and maps CALLS_DISABLED / RATE_LIMITED / TABLE_BUSY cleanly.
 * The chips follow the table's calls as the rounds poll reads them (`serverCalls`): "iletildi",
 * then "görüldü", gone when the call is done or withdrawn, and back after a reload. A change made
 * here shows at once and tells the poll (`onLocalChange`) so an older answer cannot undo it.
 */
export function useWaiterCall({
  code,
  token,
  i18n,
  onTokenOpened,
  onSessionEnded,
  onTableBusy,
  serverCalls,
  onLocalChange,
}: {
  readonly code: string;
  readonly token: string | undefined;
  readonly i18n: I18n;
  readonly onTokenOpened: (token: string, expiresAt?: number) => void;
  readonly onSessionEnded: () => void;
  readonly onTableBusy: () => void;
  /** The table's calls from the last rounds answer; null until there is one. */
  readonly serverCalls: readonly GuestCallStatus[] | null;
  readonly onLocalChange: () => void;
}): WaiterCallState {
  const [calls, setCalls] = useState<CallChips>({});
  const [busyKind, setBusyKind] = useState<CallKind | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lockRef = useRef<CallKind | null>(null);

  // Clear local call badges if the session ends.
  useEffect(() => {
    if (!token) setCalls({});
  }, [token]);

  // Every rounds answer replaces the chips: it is never older than a change made here.
  useEffect(() => {
    if (serverCalls) setCalls(chipsFromServer(serverCalls));
  }, [serverCalls]);

  const dropChip = useCallback((kind: CallKind) => {
    setCalls((prev) => {
      const next = { ...prev };
      delete next[kind];
      return next;
    });
  }, []);

  const mapError = useCallback(
    (err: unknown, kind: CallKind) => {
      if (err instanceof GuestOpError || err instanceof ApiError) {
        if (err.status === 401) {
          setCalls({});
          onSessionEnded();
          setNotice(i18n.t('problem.session'));
          return;
        }
        if (err.status === 409 && err.message === 'TABLE_BUSY') {
          onTableBusy();
          return;
        }
        if (err.status === 409 && err.message === 'CALLS_DISABLED') {
          setNotice(i18n.t('call.disabled'));
          return;
        }
        if (err.status === 409 && err.message === 'POINT_CLOSED') {
          setNotice(i18n.t('problem.closed'));
          return;
        }
        if (err.status === 409 && err.message === 'INVALID_TRANSITION') {
          // Seen or finished meanwhile: drop the chip; the poll brings back a call still open.
          dropChip(kind);
          onLocalChange();
          setNotice(i18n.t('call.cannotWithdraw'));
          return;
        }
        if (err.status === 429) {
          const secs = err instanceof GuestOpError ? err.retryAfterSeconds : undefined;
          setNotice(
            secs && secs > 0
              ? i18n.t('call.rateLimitedRetry', { seconds: secs })
              : i18n.t('call.rateLimited'),
          );
          return;
        }
      }
      setNotice(i18n.t('call.failed'));
    },
    [i18n, onSessionEnded, onTableBusy, dropChip, onLocalChange],
  );

  const callStaff = useCallback(
    async (kind: CallKind) => {
      if (lockRef.current !== null) return;
      lockRef.current = kind;
      setBusyKind(kind);
      setNotice(null);
      try {
        let activeToken = token;
        if (!activeToken) {
          const guest = await openGuest(code);
          activeToken = guest.token;
          onTokenOpened(guest.token, guest.expiresAt);
        }
        const call = await createGuestCall(code, activeToken, kind);
        setCalls((prev) => ({ ...prev, [kind]: call }));
        onLocalChange();
      } catch (err) {
        mapError(err, kind);
      } finally {
        lockRef.current = null;
        setBusyKind(null);
      }
    },
    [code, token, onTokenOpened, mapError, onLocalChange],
  );

  const withdrawCall = useCallback(
    async (kind: CallKind) => {
      const existing = calls[kind];
      if (!token || !existing || lockRef.current !== null) return;
      lockRef.current = kind;
      setBusyKind(kind);
      setNotice(null);
      try {
        await withdrawGuestCall(code, token, existing.id);
        dropChip(kind);
        onLocalChange();
      } catch (err) {
        mapError(err, kind);
      } finally {
        lockRef.current = null;
        setBusyKind(null);
      }
    },
    [calls, code, token, mapError, dropChip, onLocalChange],
  );

  return { calls, busyKind, notice, callStaff, withdrawCall };
}
