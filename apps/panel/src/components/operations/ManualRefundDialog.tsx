'use client';

import {
  OPERATION_LIMITS,
  SETTLEMENT_METHODS,
  type Currency,
  type SettlementMethod,
} from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { useDialogFocus } from '../../lib/dialog-focus';
import { majorToMinor, minorToMajorInput } from '../../lib/money';
import { validateReference } from '../../lib/ops-helpers';
import { FieldError } from '../Feedback';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function ManualRefundDialog({
  pointLabel,
  maxMinor,
  currency,
  pending,
  onSubmit,
  onCancel,
}: {
  readonly pointLabel: string;
  readonly maxMinor: number;
  readonly currency: Currency;
  readonly pending: boolean;
  readonly onSubmit: (
    method: SettlementMethod,
    amountMinor: number,
    reason: string,
    reference: string | null,
  ) => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [method, setMethod] = useState<SettlementMethod>('CASH');
  const [amountInput, setAmountInput] = useState(() => minorToMajorInput(maxMinor, currency));
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [refError, setRefError] = useState<string | undefined>(undefined);
  const [confirmMinor, setConfirmMinor] = useState<number | null>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  const boxRef = useRef<HTMLDivElement>(null);
  useDialogFocus(boxRef, {
    pending,
    onEscape: onCancel,
    initialRef: selectRef,
    focusKey: confirmMinor === null ? 'form' : 'confirm',
  });

  const handleNext = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const parsed = majorToMinor(amountInput, currency);
    if (!parsed.ok || parsed.minor <= 0 || parsed.minor > maxMinor) {
      setAmountError(i18n.t('payments.invalidAmount'));
      return;
    }
    setAmountError(undefined);
    if (!reason.trim()) {
      setReasonError(i18n.t('payments.reasonRequired'));
      return;
    }
    setReasonError(undefined);
    if (validateReference(reference) === 'tooLong') {
      setRefError(i18n.t('ops.ref.tooLong'));
      return;
    }
    setRefError(undefined);
    setConfirmMinor(parsed.minor);
  };

  if (confirmMinor !== null) {
    return (
      <div
        ref={boxRef}
        role="alertdialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="manual-refund-confirm-title"
        className={styles.dialogBox}
        data-testid="manual-refund-confirm-dialog"
      >
        <strong id="manual-refund-confirm-title">{i18n.t('ops.checks.manualRefundTitle')}</strong>
        <p data-testid="manual-refund-confirm-message">
          {i18n.t('ops.checks.manualRefundConfirm', {
            point: pointLabel,
            amount: i18n.money(confirmMinor, currency),
          })}
        </p>
        <div className={ui.inlineActions}>
          <button
            type="button"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={pending}
            onClick={() => {
              const trimmedRef = reference.trim();
              onSubmit(method, confirmMinor, reason.trim(), trimmedRef || null);
            }}
            data-testid="manual-refund-confirm-btn"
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
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby="manual-refund-title"
      className={styles.dialogBox}
      data-testid="manual-refund-dialog"
    >
      <strong id="manual-refund-title">{i18n.t('ops.checks.manualRefundTitle')}</strong>
      <p className={ui.muted}>
        {i18n.t('payments.refundMaxHint', { max: i18n.money(maxMinor, currency) })}
      </p>
      <form onSubmit={handleNext} className={ui.stack} noValidate>
        <div className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="manual-refund-method">{i18n.t('ops.checks.manualRefundMethod')}</label>
            <select
              ref={selectRef}
              id="manual-refund-method"
              className={ui.select}
              value={method}
              disabled={pending}
              onChange={(e) => setMethod(e.target.value as SettlementMethod)}
              data-testid="manual-refund-method"
            >
              {SETTLEMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {i18n.t(`ops.settlement.${m}`)}
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="manual-refund-amount">{i18n.t('payments.refundAmount')}</label>
            <input
              id="manual-refund-amount"
              type="text"
              inputMode="decimal"
              className={ui.input}
              value={amountInput}
              disabled={pending}
              onChange={(e) => setAmountInput(e.target.value)}
              data-testid="manual-refund-amount"
            />
            <FieldError message={amountError} />
          </div>
        </div>
        <div className={ui.field}>
          <label htmlFor="manual-refund-reason">{i18n.t('payments.refundReason')}</label>
          <input
            id="manual-refund-reason"
            type="text"
            className={ui.input}
            maxLength={OPERATION_LIMITS.reasonMaxLength}
            value={reason}
            disabled={pending}
            onChange={(e) => setReason(e.target.value)}
            data-testid="manual-refund-reason"
          />
          <FieldError message={reasonError} />
        </div>
        <div className={ui.field}>
          <label htmlFor="manual-refund-ref">{i18n.t('ops.checks.manualRefundReference')}</label>
          <input
            id="manual-refund-ref"
            type="text"
            className={ui.input}
            maxLength={OPERATION_LIMITS.referenceMaxLength}
            value={reference}
            disabled={pending}
            onChange={(e) => setReference(e.target.value)}
          />
          <FieldError message={refError} />
        </div>
        <div className={ui.inlineActions}>
          <button
            type="submit"
            className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
            disabled={pending}
            data-testid="manual-refund-continue-btn"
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
