'use client';

import { currencyMinorDigits, OPERATION_LIMITS } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { useDialogFocus } from '../../lib/dialog-focus';
import { formatMinorAsMajor, isSupportedCurrency, parseMajorAmount } from '../../lib/money';
import type { RefundPartDto } from '../../lib/payment-types';
import { FieldError } from '../Feedback';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';
import { useRoundText } from './round-text';

/**
 * Online refund of one payment. `maxMinor` and `parts` are the API's refundableMinor and
 * refundParts: the bound request_refund accepts now and how a full refund would be spread.
 */
export function RefundDialog({
  pointLabel,
  maxMinor,
  parts,
  currency,
  pending,
  onSubmit,
  onCancel,
}: {
  readonly pointLabel: string;
  readonly maxMinor: number;
  readonly parts: readonly RefundPartDto[];
  readonly currency: string;
  readonly pending: boolean;
  readonly onSubmit: (amountMinor: number, reason: string) => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const digits = isSupportedCurrency(currency) ? currencyMinorDigits(currency) : 2;
  const [amountInput, setAmountInput] = useState(() => formatMinorAsMajor(maxMinor, digits));
  const [reason, setReason] = useState('');
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [confirmMinor, setConfirmMinor] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const roundText = useRoundText();
  useDialogFocus(boxRef, {
    pending,
    onEscape: () => (confirmMinor !== null ? setConfirmMinor(null) : onCancel()),
    focusKey: confirmMinor === null ? 'form' : 'confirm',
  });

  const handleNext = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const parsed = parseMajorAmount(amountInput, digits);
    if (!parsed.ok || parsed.minor <= 0 || parsed.minor > maxMinor) {
      setAmountError(i18n.t('payments.invalidAmount'));
      return;
    }
    setAmountError(undefined);
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError(i18n.t('payments.reasonRequired'));
      return;
    }
    setReasonError(undefined);
    setConfirmMinor(parsed.minor);
  };

  if (confirmMinor !== null) {
    return (
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="refund-confirm-title"
        tabIndex={-1}
        className={styles.dialogBox}
        data-testid="refund-confirm-dialog"
      >
        <strong id="refund-confirm-title">{i18n.t('payments.refundDialogTitle')}</strong>
        <p data-testid="refund-confirm-message">
          {i18n.t('payments.refundConfirmPrompt', {
            point: pointLabel,
            amount: i18n.money(confirmMinor, currency),
          })}
        </p>
        <div className={ui.inlineActions}>
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => onSubmit(confirmMinor, reason.trim())}
            data-testid="refund-confirm-btn"
          >
            {pending ? i18n.t('ops.ticket.working') : i18n.t('payments.refundConfirmBtn')}
          </button>
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => setConfirmMinor(null)}
          >
            {i18n.t('action.cancel')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={boxRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="refund-dialog-title"
      tabIndex={-1}
      className={styles.dialogBox}
      data-testid="refund-dialog"
    >
      <strong id="refund-dialog-title">{i18n.t('payments.refundDialogTitle')}</strong>
      <p className={ui.muted} data-testid="refund-max-hint">
        {i18n.t('payments.refundMaxHint', { max: i18n.money(maxMinor, currency) })}
      </p>
      {parts.length > 0 && (
        <div>
          <div className={ui.muted}>{i18n.t('payments.refundPartsTitle')}</div>
          <ul className={styles.itemList} data-testid="refund-parts">
            {parts.map((part) => (
              <li
                key={part.roundId ?? 'unallocated'}
                className={styles.itemTop}
                data-refund-part={part.roundId ?? 'unallocated'}
              >
                <span>{roundText(part.roundId, part.roundNumber)}</span>
                <strong>{i18n.money(part.amountMinor, currency)}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form onSubmit={handleNext} className={ui.stack} noValidate>
        <div className={ui.field}>
          <label htmlFor="refund-amount">{i18n.t('payments.refundAmount')}</label>
          <input
            id="refund-amount"
            type="text"
            inputMode="decimal"
            className={ui.input}
            value={amountInput}
            disabled={pending}
            onChange={(e) => setAmountInput(e.target.value)}
            data-testid="refund-amount-input"
          />
          <FieldError message={amountError} />
        </div>
        <div className={ui.field}>
          <label htmlFor="refund-reason">{i18n.t('payments.refundReason')}</label>
          <input
            id="refund-reason"
            type="text"
            className={ui.input}
            maxLength={OPERATION_LIMITS.reasonMaxLength}
            value={reason}
            disabled={pending}
            onChange={(e) => setReason(e.target.value)}
            data-testid="refund-reason-input"
          />
          <FieldError message={reasonError} />
        </div>
        <div className={ui.inlineActions}>
          <button
            type="submit"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={pending}
            data-testid="refund-continue-btn"
          >
            {i18n.t('payments.refundContinueBtn')}
          </button>
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={pending}
            onClick={onCancel}
          >
            {i18n.t('action.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
