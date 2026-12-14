'use client';

import { useCallback, useEffect, useMemo, useRef, type Dispatch, type RefObject } from 'react';
import type { Cart } from './cart';
import type { GuestRoundDto } from './guestApi';
import { restoreCartFromReceipt } from './payLogic';
import type { ShoppingAction, ShoppingState } from './shoppingState';
import { useGuestBill } from './useGuestBill';

/** Server settings the guest page runs with (src/poll-config.mjs, guestRuntime). */
export interface GuestRuntime {
  readonly pollMs: number | undefined;
  /** QR_MODE=local: the lab payment simulator's http loopback page may be opened. */
  readonly localMode: boolean;
}

/**
 * The payment side of the shopping sheet: the bill, the active payment, the prompt shown when the
 * guest comes back (back button, reload, restored page) to a payment that is still open, and
 * putting a prepaid order whose payment failed back in the bag. Returns the props the sheet's
 * panels take for it.
 */
export function useShoppingPay(
  point: {
    readonly code: string;
    readonly slot: string;
    readonly localMode: boolean;
    readonly cart: Cart;
    readonly dispatch: Dispatch<ShoppingAction>;
  },
  shop: {
    readonly guestRounds: { readonly rounds: readonly GuestRoundDto[]; refreshNow: () => void };
    readonly ui: Pick<ShoppingState, 'panel' | 'busy'>;
    readonly latest: RefObject<Cart>;
    readonly persist: (next: Cart) => unknown;
    readonly onSessionEnded: () => void;
  },
) {
  const { cart, dispatch } = point;
  const { guestRounds, ui, latest, persist } = shop;
  const rounds = guestRounds.rounds;
  const receiptId = cart.receipt?.id;
  const roundsKey = useMemo(
    () => rounds.map((r) => `${r.id}:${r.state}:${r.voidedMinor}:${r.reasonCode ?? ''}`).join('|'),
    [rounds],
  );

  const billState = useGuestBill({
    code: point.code,
    slot: point.slot,
    token: cart.token,
    localMode: point.localMode,
    roundsKey,
    onSessionEnded: shop.onSessionEnded,
    onPaymentChange: guestRounds.refreshNow,
  });

  const { activePayment, phase, refreshBill } = billState;
  const prompted = useRef<string | null>(null);
  const panel = ui.panel;
  useEffect(() => {
    // Shown once per payment, when no sheet is open: the guest decides to continue or cancel
    // (never sent to the provider again without asking).
    if (!activePayment || panel !== null || prompted.current === activePayment.id) return;
    if (
      phase !== 'waiting' &&
      phase !== 'resume' &&
      phase !== 'pending' &&
      phase !== 'refused' &&
      phase !== 'cancelling'
    )
      return;
    prompted.current = activePayment.id;
    const prepaid = activePayment.scope === 'ROUND' && activePayment.roundId === receiptId;
    if (!prepaid) refreshBill();
    dispatch(prepaid ? { type: 'OPEN_RECEIPT' } : { type: 'OPEN_BILL' });
  }, [activePayment, phase, panel, receiptId, refreshBill, dispatch]);

  const openBill = useCallback(() => {
    refreshBill();
    dispatch({ type: 'OPEN_BILL' });
  }, [refreshBill, dispatch]);

  const frozen = !!cart.pending || ui.busy;
  const restoreCart = useCallback(() => {
    const current = latest.current;
    if (!current.receipt || frozen) return;
    const restored = restoreCartFromReceipt(current, current.receipt);
    persist(restored);
    dispatch({ type: 'OPEN_CART', hasLines: restored.items.length > 0, hasReceipt: true });
  }, [latest, frozen, persist, dispatch]);

  const bill = billState.bill;
  const billRound = useMemo(
    () => (receiptId ? bill?.own.find((r) => r.roundId === receiptId) : undefined),
    [receiptId, bill],
  );
  // What is owed comes from the API; keep the bill button visible while an own payment is open.
  const hasOpenPayment = activePayment !== null && phase !== null && phase !== 'done';
  const canPayBill = !!bill && bill.online && (bill.tablePayableMinor > 0 || hasOpenPayment);

  return {
    dock: {
      rounds,
      canPayBill,
      onOpenOrders: () => dispatch({ type: 'OPEN_ORDERS' }),
      onOpenBill: openBill,
    },
    receipt: { billRound, billState, onRestoreCart: restoreCart },
    orders: {
      bill,
      restorableReceiptId: receiptId,
      cartHasLines: cart.items.length > 0,
      onOpenBill: openBill,
      onRestoreCart: restoreCart,
    },
    bill: { billState, rounds },
  };
}
