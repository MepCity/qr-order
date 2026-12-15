'use client';

import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';
import { paymentStateKey } from './payLogic';
import { waitingBodyKey } from './payPhaseText';
import type { GuestBillState } from './useGuestBill';
import b from '@qr/guest-theme/Bill.module.css';
import o from '@qr/guest-theme/Orders.module.css';

/**
 * The guest's active payment: being prepared, open at the provider (continue or cancel), being
 * cancelled (followed until it ends), or ended. Never left on "cancelling" without polling.
 */
export function PayWaitingCard({
  billState,
  i18n,
}: {
  readonly billState: GuestBillState;
  readonly i18n: I18n;
}) {
  const { t, money } = i18n;
  const { activePayment, phase, waitingTimeout, payError, cancelling } = billState;
  const open = activePayment !== null && phase !== null && phase !== 'done';
  const canCancel =
    phase === 'waiting' || phase === 'resume' || phase === 'pending' || phase === 'refused';

  return (
    <>
      {payError && (
        <p className={o.reasonBox} role="alert" data-testid="pay-error">
          {t(payError.key, payError.params)}
        </p>
      )}
      {open && (
        <div
          className={b.waitingBox}
          role="status"
          aria-live="polite"
          data-testid="pay-waiting"
          data-payment-id={activePayment.id}
          data-payment-state={activePayment.state}
          data-phase={phase}
        >
          <strong className={b.waitingTitle}>
            {upperUi(t(phase === 'resume' ? 'bill.resumeTitle' : 'bill.waitingTitle'), i18n.ui)}
          </strong>
          <p className={b.hintOnBand}>{t(waitingBodyKey(phase, waitingTimeout))}</p>
          <div className={b.row}>
            <span>{t(paymentStateKey(activePayment.state, activePayment.cancelRequested))}</span>
            <strong className={b.rowAmount}>
              {money(activePayment.amountMinor, activePayment.currency)}
            </strong>
          </div>
          {(canCancel || phase === 'cancelling') && (
            <div className={o.actionRow}>
              {phase === 'resume' && (
                <button
                  type="button"
                  className={o.payDockBtn}
                  disabled={cancelling}
                  onClick={billState.continuePayment}
                  data-testid="pay-continue-btn"
                >
                  {upperUi(t('bill.resumeContinue'), i18n.ui)}
                </button>
              )}
              <button
                type="button"
                className={o.secondaryBtn}
                disabled={cancelling || !canCancel}
                onClick={() => void billState.cancelPayment()}
                data-testid="pay-cancel-btn"
              >
                {upperUi(
                  cancelling || phase === 'cancelling'
                    ? t('bill.cancelling')
                    : t('bill.cancelPayment'),
                  i18n.ui,
                )}
              </button>
            </div>
          )}
        </div>
      )}
      {activePayment && phase === 'done' && (
        <p
          className={activePayment.state === 'CAPTURED' ? b.successBox : o.reasonBox}
          role="status"
          data-testid="pay-terminal-status"
          data-payment-state={activePayment.state}
        >
          {activePayment.state === 'CAPTURED'
            ? upperUi(t(paymentStateKey(activePayment.state)), i18n.ui)
            : t(paymentStateKey(activePayment.state))}{' '}
          · {money(activePayment.amountMinor, activePayment.currency)}
        </p>
      )}
    </>
  );
}
