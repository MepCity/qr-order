'use client';

import { useState } from 'react';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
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
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';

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
    <div className={b.prepaidBox} data-testid="prepaid-pay-box">
      <PayWaitingCard billState={billState} i18n={i18n} />
      {onlineDisabled && (
        <p className={o.reasonBox} data-testid="prepaid-online-disabled">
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
            <p className={o.reasonBox} role="alert" data-testid="prepaid-local-error">
              {localError}
            </p>
          )}
          <div className={o.actionRow}>
            <button
              type="button"
              className={b.prepaidBtn}
              disabled={starting || !request}
              onClick={handlePayNow}
              data-testid="pay-round-now"
              data-amount-minor={request?.amountMinor ?? 0}
            >
              <span>
                {upperUi(
                  starting
                    ? t('bill.starting')
                    : request && bill
                      ? t('bill.payRoundButton')
                      : t('bill.loading'),
                  i18n.ui,
                )}
              </span>
              {!starting && request && bill && <b>{money(request.amountMinor, bill.currency)}</b>}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
