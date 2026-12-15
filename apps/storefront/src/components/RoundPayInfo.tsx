'use client';

import type { I18n } from '../i18n';
import type { GuestBillRoundDto } from './guestPayApi';
import o from '@qr/guest-theme/Orders.module.css';

/**
 * What the bill says about one of the guest's rounds: what is left to pay, what was refunded, and
 * whether a payment for it is in progress. Only the API's figures are shown, none is derived.
 */
export function RoundPayInfo({
  billRound,
  currency,
  testIdPrefix,
  i18n,
}: {
  readonly billRound: GuestBillRoundDto;
  readonly currency: string;
  readonly testIdPrefix: string;
  readonly i18n: I18n;
}) {
  const { t, money } = i18n;
  const partlyPaid = billRound.payableMinor < billRound.totalMinor;
  return (
    <>
      {(partlyPaid || billRound.refundedMinor > 0) && (
        <div className={o.payMetaRow} data-testid={`${testIdPrefix}-paid`}>
          {partlyPaid && (
            <span data-testid={`${testIdPrefix}-remaining`}>
              {t('orders.remainingAmount', { amount: money(billRound.payableMinor, currency) })}
            </span>
          )}
          {billRound.refundedMinor > 0 && (
            <span data-testid={`${testIdPrefix}-refunded`}>
              {t('orders.refundedAmount', { amount: money(billRound.refundedMinor, currency) })}
            </span>
          )}
        </div>
      )}
      {billRound.availableMinor < billRound.payableMinor && (
        <p className={o.payHint} data-testid={`${testIdPrefix}-in-progress`}>
          {t('orders.paymentInProgress')}
        </p>
      )}
    </>
  );
}
