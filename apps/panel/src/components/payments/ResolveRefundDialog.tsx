'use client';

import { OPERATION_LIMITS } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { useDialogFocus } from '../../lib/dialog-focus';
import { FieldError } from '../Feedback';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';

/** Records the outcome of a refund whose result is unknown (decision 60); `target` names it. */
export function ResolveRefundDialog({
  target,
  pending,
  onSubmit,
  onCancel,
}: {
  readonly target: string;
  readonly pending: boolean;
  readonly onSubmit: (outcome: 'SUCCEEDED' | 'FAILED', reason: string) => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [outcome, setOutcome] = useState<'SUCCEEDED' | 'FAILED'>('SUCCEEDED');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const boxRef = useRef<HTMLDivElement>(null);
  useDialogFocus(boxRef, { pending, onEscape: onCancel });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError(i18n.t('payments.reasonRequired'));
      return;
    }
    setReasonError(undefined);
    onSubmit(outcome, trimmed);
  };

  return (
    <div
      ref={boxRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="resolve-refund-title"
      tabIndex={-1}
      className={styles.dialogBox}
      data-testid="resolve-refund-dialog"
    >
      <strong id="resolve-refund-title">{i18n.t('payments.resolveDialogTitle')}</strong>
      <p data-testid="resolve-refund-target">{target}</p>
      <form onSubmit={handleSubmit} className={ui.stack} noValidate>
        <div className={ui.field}>
          <label htmlFor="resolve-outcome">{i18n.t('payments.resolveOutcome')}</label>
          <select
            id="resolve-outcome"
            className={ui.select}
            value={outcome}
            disabled={pending}
            onChange={(e) => setOutcome(e.target.value as 'SUCCEEDED' | 'FAILED')}
            data-testid="resolve-outcome-select"
          >
            <option value="SUCCEEDED">{i18n.t('payments.resolveSucceeded')}</option>
            <option value="FAILED">{i18n.t('payments.resolveFailed')}</option>
          </select>
        </div>
        <div className={ui.field}>
          <label htmlFor="resolve-reason">{i18n.t('payments.resolveReason')}</label>
          <input
            id="resolve-reason"
            type="text"
            className={ui.input}
            maxLength={OPERATION_LIMITS.reasonMaxLength}
            value={reason}
            disabled={pending}
            onChange={(e) => setReason(e.target.value)}
            data-testid="resolve-reason-input"
          />
          <FieldError message={reasonError} />
        </div>
        <div className={ui.inlineActions}>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary} ${styles.touchBtn}`}
            disabled={pending}
            data-testid="resolve-submit-btn"
          >
            {pending ? i18n.t('ops.ticket.working') : i18n.t('payments.resolveSubmit')}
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
