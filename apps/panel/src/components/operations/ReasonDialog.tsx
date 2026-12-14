'use client';

import { OPERATION_LIMITS } from '@qr/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { validateReason, validateReference } from '../../lib/ops-helpers';
import { FieldError } from '../Feedback';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function ReasonDialog({
  title,
  target,
  body,
  confirmLabel,
  mode = 'reason',
  required = true,
  danger = true,
  pending = false,
  onSubmit,
  onCancel,
}: {
  readonly title: string;
  /** What the action will affect (e.g. the check's point and round count), shown prominently. */
  readonly target?: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly mode?: 'reason' | 'reference';
  readonly required?: boolean;
  readonly danger?: boolean;
  readonly pending?: boolean;
  readonly onSubmit: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (mode === 'reason') {
      const err = validateReason(value, required);
      if (err === 'required') {
        setError(i18n.t('ops.reason.required'));
        return;
      }
      if (err === 'tooLong') {
        setError(i18n.t('ops.reason.tooLong'));
        return;
      }
    } else {
      const err = validateReference(value);
      if (err === 'tooLong') {
        setError(i18n.t('ops.ref.tooLong'));
        return;
      }
    }
    setError(undefined);
    onSubmit(value.trim());
  };

  const maxLen =
    mode === 'reason' ? OPERATION_LIMITS.reasonMaxLength : OPERATION_LIMITS.referenceMaxLength;
  const label =
    mode === 'reason'
      ? i18n.t(required ? 'ops.reason.label' : 'ops.reason.optional')
      : i18n.t('ops.ref.label');
  const placeholder =
    mode === 'reason' ? i18n.t('ops.reason.placeholder') : i18n.t('ops.ref.placeholder');

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="reason-dialog-title"
      className={styles.dialogBox}
      data-testid="reason-dialog"
    >
      <strong id="reason-dialog-title">{title}</strong>
      {target && <p data-testid="reason-dialog-target">{target}</p>}
      {body && <p className={ui.muted}>{body}</p>}
      <form onSubmit={handleSubmit} className={ui.stack} noValidate>
        <div className={ui.field}>
          <label htmlFor="reason-dialog-input">{label}</label>
          <input
            ref={inputRef}
            id="reason-dialog-input"
            type="text"
            className={ui.input}
            maxLength={maxLen}
            value={value}
            disabled={pending}
            placeholder={placeholder}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(undefined);
            }}
            data-testid="reason-dialog-input"
          />
          <FieldError message={error} />
        </div>
        <div className={ui.inlineActions}>
          <button
            type="submit"
            className={`${ui.button} ${styles.touchBtn} ${danger ? ui.danger : ui.primary}`}
            disabled={pending}
            data-testid="reason-dialog-submit"
          >
            {pending ? i18n.t('ops.ticket.working') : confirmLabel}
          </button>
          <button
            type="button"
            className={`${ui.button} ${styles.touchBtn}`}
            disabled={pending}
            onClick={onCancel}
            data-testid="reason-dialog-cancel"
          >
            {i18n.t('action.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
