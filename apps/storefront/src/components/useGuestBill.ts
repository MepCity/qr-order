'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './cart';
import { fetchGuestBill, type GuestBillDto, type GuestPaymentDto } from './guestPayApi';
import { mapGuestPaymentError, type PaymentErrorSpec } from './payLogic';
import type { PaymentPhase } from './payNavigation';
import { useGuestPayment, type StartPayArgs } from './useGuestPayment';

export type { StartPayArgs };

export interface GuestBillState {
  readonly bill: GuestBillDto | null;
  readonly loading: boolean;
  readonly billError: PaymentErrorSpec | null;
  readonly activePayment: GuestPaymentDto | null;
  /** What the screen does with the active payment (payNavigation.ts). */
  readonly phase: PaymentPhase | null;
  readonly waitingTimeout: boolean;
  readonly payError: PaymentErrorSpec | null;
  readonly starting: boolean;
  readonly cancelling: boolean;
  /** Reads the bill again from scratch (opening the sheet, after a payment). */
  readonly refreshBill: () => void;
  /** Reads the bill again conditionally (ETag) while the sheet is open. */
  readonly pollBill: () => void;
  readonly startPayment: (args: StartPayArgs) => Promise<void>;
  readonly continuePayment: () => void;
  readonly cancelPayment: () => Promise<void>;
  readonly clearPayFeedback: () => void;
}

export function useGuestBill(opts: {
  readonly code: string;
  readonly slot: string;
  readonly token: string | undefined;
  readonly localMode: boolean;
  readonly roundsKey: string;
  readonly onSessionEnded: () => void;
  readonly onPaymentChange: () => void;
}): GuestBillState {
  const { code, slot, token, localMode, roundsKey, onSessionEnded, onPaymentChange } = opts;
  const [bill, setBill] = useState<GuestBillDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [billError, setBillError] = useState<PaymentErrorSpec | null>(null);

  const etagRef = useRef<string | null>(null);
  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const endedRef = useRef(onSessionEnded);
  const changeRef = useRef(onPaymentChange);
  endedRef.current = onSessionEnded;
  changeRef.current = onPaymentChange;

  const loadBill = useCallback(
    async (forceFresh: boolean) => {
      abortRef.current?.abort();
      if (!token) {
        setBill(null);
        setBillError(null);
        setLoading(false);
        return;
      }
      const gen = ++genRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      if (forceFresh) etagRef.current = null;
      setLoading(true);
      try {
        const res = await fetchGuestBill(code, token, etagRef.current, controller.signal);
        if (gen !== genRef.current || controller.signal.aborted) return;
        if (!res.notModified) {
          etagRef.current = res.etag;
          setBill(res.data);
        }
        setBillError(null);
      } catch (err) {
        if (gen !== genRef.current || controller.signal.aborted) return;
        if (err instanceof ApiError && (err.status === 401 || err.message === 'VISIT_CLOSED')) {
          setBill(null);
          endedRef.current();
          return;
        }
        setBillError(mapGuestPaymentError(err));
      } finally {
        if (gen === genRef.current) setLoading(false);
      }
    },
    [code, token],
  );

  const refreshBill = useCallback(() => {
    void loadBill(true);
  }, [loadBill]);

  const pollBill = useCallback(() => {
    void loadBill(false);
  }, [loadBill]);

  useEffect(() => {
    etagRef.current = null;
    setBill(null);
    setBillError(null);
    void loadBill(true);
    return () => {
      abortRef.current?.abort();
    };
  }, [code, token, loadBill]);

  useEffect(() => {
    if (token) void loadBill(false);
  }, [roundsKey, token, loadBill]);

  const handleSettled = useCallback(() => {
    changeRef.current();
    void loadBill(true);
  }, [loadBill]);

  const payment = useGuestPayment({
    code,
    slot,
    token,
    bill,
    localMode,
    onSessionEnded,
    onSettled: handleSettled,
  });

  return {
    bill,
    loading,
    billError,
    ...payment,
    refreshBill,
    pollBill,
  };
}
