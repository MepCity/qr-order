'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decimalSeparator } from '../i18n/format';
import type { MessageKey } from '../i18n/messages';
import type { GuestBillDto } from './guestPayApi';
import {
  checkCustomAmount,
  minorToPayInput,
  payRequestFor,
  reconcileBillChoice,
  type BillPayChoice,
  type PayRequestBody,
} from './payAmounts';

/**
 * The guest's pay choice in the bill sheet. Amounts come from the bill (payAmounts.ts). A typed
 * amount is the guest's own text: never refilled when emptied, checked on blur and on submit.
 * When a reloaded bill changes the amount of the chosen option, the guest is told; when the
 * chosen scope becomes unavailable, the choice is cleared rather than silently widened.
 */
export function useBillChoice(bill: GuestBillDto | null, locale: string) {
  const [choice, setChoice] = useState<BillPayChoice | null>(null);
  const [customInput, setCustomInput] = useState('');
  const [customError, setCustomError] = useState<MessageKey | null>(null);
  const [changedTo, setChangedTo] = useState<number | null>(null);
  const [scopeCleared, setScopeCleared] = useState<BillPayChoice | null>(null);
  const separator = useMemo(() => decimalSeparator(locale), [locale]);
  const hadBillRef = useRef(false);
  const shown = useRef<{ choice: BillPayChoice; amount: number } | null>(null);

  useEffect(() => {
    if (!bill) return;
    const next = reconcileBillChoice(choice, bill, hadBillRef.current);
    hadBillRef.current = true;
    if (next.choice !== choice) setChoice(next.choice);
    if (next.clearedFrom !== null) {
      setScopeCleared(next.clearedFrom);
      setChangedTo(null);
    }
  }, [bill, choice]);

  const customCheck = bill && customInput.trim() ? checkCustomAmount(customInput, bill) : null;
  const request: PayRequestBody | null = bill
    ? payRequestFor(choice, bill, customCheck?.ok ? customCheck.minor : null)
    : null;

  // own / table: an amount that changed under the guest's eyes is announced before they pay.
  const fixedAmount =
    choice === 'custom' || choice === null ? null : (request?.amountMinor ?? null);
  useEffect(() => {
    const before = shown.current;
    if (fixedAmount === null || choice === null || choice === 'custom') {
      shown.current = null;
      return;
    }
    if (before && before.choice === choice && before.amount !== fixedAmount) {
      setChangedTo(fixedAmount);
    }
    shown.current = { choice, amount: fixedAmount };
  }, [choice, fixedAmount]);

  const selectChoice = useCallback(
    (next: BillPayChoice) => {
      setChoice(next);
      setScopeCleared(null);
      setChangedTo(null);
      setCustomError(null);
      if (next === 'custom' && bill && customInput === '') {
        setCustomInput(minorToPayInput(bill.customMaxMinor, bill.currency, separator));
      }
    },
    [bill, customInput, separator],
  );

  const changeCustom = useCallback((next: string) => {
    setCustomInput(next);
    setCustomError(null);
  }, []);

  const blurCustom = useCallback(() => {
    if (!bill || !customInput.trim()) return;
    const check = checkCustomAmount(customInput, bill);
    setCustomError(check.ok ? null : check.errorKey);
  }, [bill, customInput]);

  const setCustomMinor = useCallback(
    (minor: number) => {
      if (!bill) return;
      setCustomInput(minorToPayInput(minor, bill.currency, separator));
      setCustomError(null);
    },
    [bill, separator],
  );

  /** The request to send now, or null with the reason shown next to the amount field. */
  const submitRequest = useCallback((): PayRequestBody | null => {
    if (!bill || choice === null) return null;
    if (choice === 'custom') {
      const check = checkCustomAmount(customInput, bill);
      if (!check.ok) {
        setCustomError(check.errorKey);
        return null;
      }
    }
    setChangedTo(null);
    setScopeCleared(null);
    return request;
  }, [bill, choice, customInput, request]);

  return {
    choice,
    customInput,
    customError,
    changedTo,
    scopeCleared,
    request,
    selectChoice,
    changeCustom,
    blurCustom,
    setCustomMinor,
    submitRequest,
  };
}
