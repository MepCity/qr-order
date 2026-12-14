import type { MessageKey } from '../i18n/messages';
import type { PaymentPhase } from './payNavigation';

/** The text the card shows for a phase (`slow`: the wait passed its limit). */
export function waitingBodyKey(phase: PaymentPhase, slow: boolean): MessageKey {
  switch (phase) {
    case 'waiting':
      return slow ? 'bill.waitingTimeout' : 'bill.waitingBody';
    case 'redirect':
      return 'bill.redirecting';
    case 'resume':
      return 'bill.resumeBody';
    case 'pending':
      return slow ? 'bill.pendingSlow' : 'bill.pendingBody';
    case 'refused':
      return 'bill.redirectRefused';
    case 'cancelling':
      return slow ? 'bill.cancelSlow' : 'bill.cancelRequested';
    case 'done':
      return 'bill.waitingBody';
  }
}
