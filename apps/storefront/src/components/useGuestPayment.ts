'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './cart';
import {
  cancelGuestPayment,
  fetchGuestPayment,
  startGuestPayment,
  type GuestBillDto,
  type GuestPaymentDto,
} from './guestPayApi';
import { BackoffPoller, mapGuestPaymentError, type PaymentErrorSpec } from './payLogic';
import {
  navigateToProvider,
  parsePaymentRedirect,
  paymentPhase,
  type PaymentPhase,
} from './payNavigation';
import {
  beginPayAttempt,
  dropUnsavedAttemptWithoutOpenPayment,
  findOpenBillPayment,
  forgetRefusedAttempt,
  type StartPayArgs,
} from './payStart';
import { clearPayAttempt, readPayAttempt, savePayReturnSession } from './payStorage';

export type { StartPayArgs };

/** After this long without an end, the guest is told it is taking a while. */
const SLOW_MS = 10_000;

export function useGuestPayment(opts: {
  readonly code: string;
  readonly slot: string;
  readonly token: string | undefined;
  readonly bill: GuestBillDto | null;
  /** Local mode (QR_MODE=local): the lab simulator's http loopback address may be opened. */
  readonly localMode: boolean;
  readonly onSessionEnded: () => void;
  /** The payment ended or the start was refused: the bill is read again. */
  readonly onSettled: () => void;
}) {
  const { code, slot, token, bill, localMode, onSessionEnded, onSettled } = opts;
  const [activePayment, setActivePayment] = useState<GuestPaymentDto | null>(null);
  const [phase, setPhase] = useState<PaymentPhase | null>(null);
  const [waitingTimeout, setWaitingTimeout] = useState(false);
  const [payError, setPayError] = useState<PaymentErrorSpec | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const pollerRef = useRef<BackoffPoller<GuestPaymentDto> | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const startLock = useRef(false);
  const cancelLock = useRef(false);
  /** The payment this page itself just started: the only one opened without asking. */
  const autoNavigateId = useRef<string | null>(null);
  const endedRef = useRef(onSessionEnded);
  const settledRef = useRef(onSettled);
  endedRef.current = onSessionEnded;
  settledRef.current = onSettled;

  const stopPoller = useCallback(() => {
    pollerRef.current?.dispose();
    pollerRef.current = null;
  }, []);

  /** Applies a snapshot; true when polling should stop (ended, or the guest is being sent on). */
  const applySnapshot = useCallback(
    (payment: GuestPaymentDto, prepaidRoundId: string | null): boolean => {
      setActivePayment(payment);
      if (payment.returnCode) {
        savePayReturnSession(payment.returnCode, { qrToken: code, slot, prepaidRoundId });
      }
      const next = paymentPhase(payment, autoNavigateId.current === payment.id, localMode);
      setPhase(next);
      if (next === 'redirect') {
        const redirect = parsePaymentRedirect(payment.redirect, localMode);
        autoNavigateId.current = null;
        activeIdRef.current = null;
        stopPoller();
        if (redirect) navigateToProvider(redirect);
        return true;
      }
      if (next === 'done') {
        autoNavigateId.current = null;
        activeIdRef.current = null;
        clearPayAttempt(slot);
        settledRef.current();
        return true;
      }
      activeIdRef.current = payment.id;
      return false;
    },
    [code, slot, localMode, stopPoller],
  );

  const beginPolling = useCallback(
    (paymentId: string, activeToken: string, prepaidRoundId: string | null) => {
      stopPoller();
      activeIdRef.current = paymentId;
      setWaitingTimeout(false);
      const poller = new BackoffPoller<GuestPaymentDto>({
        fetch: (etag, signal) => fetchGuestPayment(code, activeToken, paymentId, etag, signal),
        onData: (p) => void applySnapshot(p, prepaidRoundId),
        // Polls until the payment ends: a payment the guest left open, or asked to cancel, is
        // followed to its end; leaving for the provider disposes the poller instead.
        isDone: (p) => p.state !== 'CREATED' && p.state !== 'PENDING',
        // The guest watches this screen: every second until "taking a while", then backing off.
        steadyMs: SLOW_MS,
        timeoutMs: SLOW_MS,
        onTimeout: () => setWaitingTimeout(true),
        onError: (err) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
            clearPayAttempt(slot);
            activeIdRef.current = null;
            setActivePayment(null);
            setPhase(null);
            if (err.status === 401) endedRef.current();
            return true;
          }
          return false;
        },
      });
      pollerRef.current = poller;
      poller.start();
    },
    [code, slot, stopPoller, applySnapshot],
  );

  /**
   * Follows the payment this device last started, if any (load, back button, restored page).
   * Never resends an unsaved start attempt automatically: recovery relies solely on adopting the
   * guest's own open CREATED/PENDING payment from bill.payments.
   */
  const resumeStored = useCallback(() => {
    if (!token) return;
    const stored = readPayAttempt(slot);
    if (!stored?.paymentId) return;
    const prepaidRoundId = stored.scope === 'ROUND' ? stored.roundId : null;
    beginPolling(stored.paymentId, token, prepaidRoundId);
  }, [slot, token, beginPolling]);

  useEffect(() => {
    if (!token) {
      stopPoller();
      activeIdRef.current = null;
      setActivePayment(null);
      setPhase(null);
      return;
    }
    resumeStored();
    return () => stopPoller();
  }, [token, resumeStored, stopPoller]);

  useEffect(() => {
    // Independent of local/session storage: adopt any own CREATED/PENDING payment listed by the
    // bill answer so the guest always has a resume/cancel choice (never auto-redirected).
    // If the bill shows no open payment of this guest, drop any stale unsaved attempt.
    if (!token || !bill || startLock.current) return;
    if (activePayment !== null && phase !== null && phase !== 'done') return;
    const open = findOpenBillPayment(bill);
    if (!open) {
      dropUnsavedAttemptWithoutOpenPayment(slot, bill);
      return;
    }
    autoNavigateId.current = null;
    setPayError(null);
    const prepaidRoundId = open.scope === 'ROUND' ? open.roundId : null;
    if (!applySnapshot(open, prepaidRoundId)) {
      beginPolling(open.id, token, prepaidRoundId);
    }
  }, [bill, token, slot, activePayment, phase, applySnapshot, beginPolling]);

  useEffect(() => {
    // A page restored from the back-forward cache keeps its state but its poller was disposed
    // when the guest left for the provider: follow the payment again, without sending them back.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      autoNavigateId.current = null;
      resumeStored();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [resumeStored]);

  const startPayment = useCallback(
    async (args: StartPayArgs) => {
      if (!token || startLock.current) return;
      startLock.current = true;
      setStarting(true);
      setPayError(null);
      setWaitingTimeout(false);
      try {
        const attempt = beginPayAttempt(slot, args);
        const payment = await startGuestPayment(code, token, attempt.key, attempt.request);
        attempt.started(payment.id);
        autoNavigateId.current = payment.id;
        if (!applySnapshot(payment, attempt.prepaidRoundId)) {
          beginPolling(payment.id, token, attempt.prepaidRoundId);
        }
      } catch (err) {
        forgetRefusedAttempt(slot, err);
        if (err instanceof ApiError && err.status === 401) endedRef.current();
        // An amount refusal (AMOUNT_CHANGED, AMOUNT_OUT_OF_RANGE, NOTHING_DUE) reloads the bill
        // through onSettled; the guest sees the new amount and confirms again. No retry here.
        setPayError(mapGuestPaymentError(err));
        settledRef.current();
      } finally {
        startLock.current = false;
        setStarting(false);
      }
    },
    [code, slot, token, beginPolling, applySnapshot],
  );

  /** The guest chose to go back to the provider page of a payment still open. */
  const continuePayment = useCallback(() => {
    if (!activePayment || phase !== 'resume') return;
    const redirect = parsePaymentRedirect(activePayment.redirect, localMode);
    if (!redirect) return;
    stopPoller();
    navigateToProvider(redirect);
  }, [activePayment, phase, localMode, stopPoller]);

  const cancelPayment = useCallback(async () => {
    if (!token || !activePayment || cancelLock.current) return;
    cancelLock.current = true;
    setCancelling(true);
    setPayError(null);
    const roundId = activePayment.scope === 'ROUND' ? activePayment.roundId : null;
    try {
      const updated = await cancelGuestPayment(code, token, activePayment.id);
      autoNavigateId.current = null;
      // CREATED ends at once; PENDING only asks: the poller follows it until it ends.
      if (!applySnapshot(updated, roundId)) beginPolling(updated.id, token, roundId);
    } catch (err) {
      setPayError(mapGuestPaymentError(err));
      // Whatever happened (it ended meanwhile, the network failed), read the payment again.
      beginPolling(activePayment.id, token, roundId);
    } finally {
      cancelLock.current = false;
      setCancelling(false);
    }
  }, [code, token, activePayment, applySnapshot, beginPolling]);

  const clearPayFeedback = useCallback(() => {
    setPayError(null);
    if (phase === 'done') {
      setActivePayment(null);
      setPhase(null);
    }
  }, [phase]);

  return {
    activePayment,
    phase,
    waitingTimeout,
    payError,
    starting,
    cancelling,
    startPayment,
    continuePayment,
    cancelPayment,
    clearPayFeedback,
  };
}
