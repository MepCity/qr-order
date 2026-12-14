'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import {
  BuyerFieldsForm,
  EMPTY_BUYER_DRAFT,
  validateBuyerDraft,
  type BuyerDraft,
} from './BuyerFieldsForm';
import type { GuestBillRoundDto } from './guestPayApi';
import { roundPayRequest } from './payAmounts';
import { PayWaitingCard } from './PayWaitingCard';
import type { GuestBillState } from './useGuestBill';
import ops from './GuestOps.module.css';

/**
 * Paying a prepaid round. The amount is the round's available amount from the bill, sent with
 * `exact`: a round that changed meanwhile is refused (AMOUNT_CHANGED), the bill is read again and
 * the guest confirms the new amount.
 */
export function PrepaidPayBox({
  billRound,
  billState,
  i18n,
}: {
  readonly billRound: GuestBillRoundDto | undefined;
  readonly billState: GuestBillState;
  readonly i18n: I18n;
}) {
  const { t, money } = i18n;
  const [buyerDraft, setBuyerDraft] = useState<BuyerDraft>(EMPTY_BUYER_DRAFT);
  const [localError, setLocalError] = useState<string | null>(null);
  const { bill, activePayment, phase, starting } = billState;
  const isWaiting = activePayment !== null && phase !== null && phase !== 'done';
  const onlineDisabled = bill !== null && !bill.online;
  const request = billRound ? roundPayRequest(billRound) : null;

  function handlePayNow() {
    if (starting || isWaiting || onlineDisabled || !request || !bill) return;
    setLocalError(null);
    billState.clearPayFeedback();
    const check = validateBuyerDraft(bill.buyerFields, buyerDraft);
    if (!check.ok) {
      setLocalError(t(check.errorKey));
      return;
    }
    setBuyerDraft(EMPTY_BUYER_DRAFT);
    void billState.startPayment({
      ...request,
      ...(check.buyer ? { buyer: check.buyer, buyerConsent: check.consent } : {}),
    });
  }

  return (
    <div data-testid="prepaid-pay-box">
      <PayWaitingCard billState={billState} i18n={i18n} />
      {onlineDisabled && (
        <p className={ops.reasonText} data-testid="prepaid-online-disabled">
          {t('bill.payRoundUnavailable')}
        </p>
      )}
      {!isWaiting && !onlineDisabled && (
        <>
          <BuyerFieldsForm
            fields={bill?.buyerFields ?? []}
            draft={buyerDraft}
            error={null}
            disabled={starting}
            i18n={i18n}
            onChange={setBuyerDraft}
          />
          {localError && (
            <p className={ops.reasonText} role="alert" data-testid="prepaid-local-error">
              {localError}
            </p>
          )}
          <div className={ops.actionRow}>
            <button
              type="button"
              className={ops.payDockBtn}
              disabled={starting || !request}
              onClick={handlePayNow}
              data-testid="pay-round-now"
              data-amount-minor={request?.amountMinor ?? 0}
            >
              {starting
                ? t('bill.starting')
                : request && bill
                  ? t('bill.payRoundButton', { amount: money(request.amountMinor, bill.currency) })
                  : t('bill.loading')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
