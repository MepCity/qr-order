'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decimalSeparator } from '../i18n/format';
import type { MessageKey } from '../i18n/messages';
import type { GuestBillDto } from './guestPayApi';
import {
  checkCustomAmount,
  choiceAvailable,
  minorToPayInput,
  payRequestFor,
  type BillPayChoice,
  type PayRequestBody,
} from './payAmounts';

const ORDER: readonly BillPayChoice[] = ['own', 'table', 'custom'];

/**
 * The guest's pay choice in the bill sheet. Amounts come from the bill (payAmounts.ts). A typed
 * amount is the guest's own text: never refilled when emptied, checked on blur and on submit.
 * When a reloaded bill changes the amount of the chosen option, the guest is told.
 */
export function useBillChoice(bill: GuestBillDto | null, locale: string) {
  const [choice, setChoice] = useState<BillPayChoice>('own');
  const [customInput, setCustomInput] = useState('');
  const [customError, setCustomError] = useState<MessageKey | null>(null);
  const [changedTo, setChangedTo] = useState<number | null>(null);
  const separator = useMemo(() => decimalSeparator(locale), [locale]);
  const shown = useRef<{ choice: BillPayChoice; amount: number } | null>(null);

  useEffect(() => {
    if (!bill || choiceAvailable(choice, bill)) return;
    const next = ORDER.find((c) => choiceAvailable(c, bill));
    if (next) setChoice(next);
  }, [bill, choice]);

  const customCheck = bill && customInput.trim() ? checkCustomAmount(customInput, bill) : null;
  const request: PayRequestBody | null = bill
    ? payRequestFor(choice, bill, customCheck?.ok ? customCheck.minor : null)
    : null;

  // own / table: an amount that changed under the guest's eyes is announced before they pay.
  const fixedAmount = choice === 'custom' ? null : (request?.amountMinor ?? null);
  useEffect(() => {
    const before = shown.current;
    if (fixedAmount === null) {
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
    if (!bill) return null;
    if (choice === 'custom') {
      const check = checkCustomAmount(customInput, bill);
      if (!check.ok) {
        setCustomError(check.errorKey);
        return null;
      }
    }
    setChangedTo(null);
    return request;
  }, [bill, choice, customInput, request]);

  return {
    choice,
    customInput,
    customError,
    changedTo,
    request,
    selectChoice,
    changeCustom,
    blurCustom,
    setCustomMinor,
    submitRequest,
  };
}
