'use client';

import type { I18n } from '../i18n';
import type { MessageKey } from '../i18n/messages';
import { paymentStateKey } from './payLogic';
import type { PaymentPhase } from './payNavigation';
import type { GuestBillState } from './useGuestBill';
import ops from './GuestOps.module.css';

function bodyKey(phase: PaymentPhase, slow: boolean): MessageKey {
  switch (phase) {
    case 'waiting':
      return slow ? 'bill.waitingTimeout' : 'bill.waitingBody';
    case 'redirect':
      return 'bill.redirecting';
    case 'resume':
      return 'bill.resumeBody';
    case 'pending':
      return slow ? 'bill.pendingSlow' : 'bill.pendingBody';
    case 'cancelling':
      return slow ? 'bill.cancelSlow' : 'bill.cancelRequested';
    case 'done':
      return 'bill.waitingBody';
  }
}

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
  const canCancel = phase === 'waiting' || phase === 'resume' || phase === 'pending';

  return (
    <>
      {payError && (
        <p className={ops.reasonText} role="alert" data-testid="pay-error">
          {t(payError.key, payError.params)}
        </p>
      )}
      {open && (
        <div
          className={ops.payWaitingBox}
          role="status"
          aria-live="polite"
          data-testid="pay-waiting"
          data-payment-id={activePayment.id}
          data-payment-state={activePayment.state}
          data-phase={phase}
        >
          <strong>{t(phase === 'resume' ? 'bill.resumeTitle' : 'bill.waitingTitle')}</strong>
          <p className={ops.payHint}>{t(bodyKey(phase, waitingTimeout))}</p>
          <div className={ops.lineRow}>
            <span>{t(paymentStateKey(activePayment.state, activePayment.cancelRequested))}</span>
            <strong>{money(activePayment.amountMinor, activePayment.currency)}</strong>
          </div>
          {(canCancel || phase === 'cancelling') && (
            <div className={ops.actionRow}>
              {phase === 'resume' && (
                <button
                  type="button"
                  className={ops.payDockBtn}
                  disabled={cancelling}
                  onClick={billState.continuePayment}
                  data-testid="pay-continue-btn"
                >
                  {t('bill.resumeContinue')}
                </button>
              )}
              <button
                type="button"
                className={ops.secondaryBtn}
                disabled={cancelling || !canCancel}
                onClick={() => void billState.cancelPayment()}
                data-testid="pay-cancel-btn"
              >
                {cancelling || phase === 'cancelling'
                  ? t('bill.cancelling')
                  : t('bill.cancelPayment')}
              </button>
            </div>
          )}
        </div>
      )}
      {activePayment && phase === 'done' && (
        <p
          className={activePayment.state === 'CAPTURED' ? ops.paySuccessBox : ops.reasonText}
          role="status"
          data-testid="pay-terminal-status"
          data-payment-state={activePayment.state}
        >
          {t(paymentStateKey(activePayment.state))} ·{' '}
          {money(activePayment.amountMinor, activePayment.currency)}
        </p>
      )}
    </>
  );
}
