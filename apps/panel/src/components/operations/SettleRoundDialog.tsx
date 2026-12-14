'use client';

import {
  OPERATION_LIMITS,
  SETTLEMENT_METHODS,
  type Currency,
  type SettlementMethod,
} from '@qr/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { validateReference } from '../../lib/ops-helpers';
import { FieldError } from '../Feedback';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

export function SettleRoundDialog({
  roundNumber,
  amountMinor,
  currency,
  pending,
  onSubmit,
  onCancel,
}: {
  readonly roundNumber: number | null;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly pending: boolean;
  readonly onSubmit: (method: SettlementMethod, reference: string | null) => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const [method, setMethod] = useState<SettlementMethod>('CASH');
  const [reference, setReference] = useState('');
  const [refError, setRefError] = useState<string | undefined>(undefined);
  const selectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    selectRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (validateReference(reference) === 'tooLong') {
      setRefError(i18n.t('ops.ref.tooLong'));
      return;
    }
    setRefError(undefined);
    const trimmed = reference.trim();
    onSubmit(method, trimmed.length > 0 ? trimmed : null);
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="settle-dialog-title"
      className={styles.dialogBox}
      data-testid="settle-dialog"
    >
      <strong id="settle-dialog-title">
        {i18n.t('ops.inbox.settleTitle')}{' '}
        {roundNumber !== null ? `· ${i18n.t('ops.ticket.round', { number: roundNumber })}` : ''}
      </strong>
      <p className={styles.noteBox} data-testid="settle-manual-disclaimer">
        {i18n.t('ops.inbox.settleDisclaimer')}
      </p>
      <form onSubmit={submit} className={ui.stack} noValidate>
        <div className={ui.row}>
          <div className={ui.field}>
            <label htmlFor="settle-method">{i18n.t('ops.inbox.settleMethod')}</label>
            <select
              ref={selectRef}
              id="settle-method"
              className={ui.select}
              value={method}
              disabled={pending}
              onChange={(e) => setMethod(e.target.value as SettlementMethod)}
              data-testid="settle-method"
            >
              {SETTLEMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {i18n.t(`ops.settlement.${m}`)}
                </option>
              ))}
            </select>
          </div>
          <div className={ui.field}>
            <label htmlFor="settle-amount">{i18n.t('ops.inbox.settleAmount')}</label>
            <input
              id="settle-amount"
              type="text"
              className={ui.input}
              value={i18n.money(amountMinor, currency)}
              readOnly
              aria-readonly="true"
              data-testid="settle-amount"
            />
          </div>
        </div>
        <div className={ui.field}>
          <label htmlFor="settle-ref">{i18n.t('ops.ref.label')}</label>
          <input
            id="settle-ref"
            type="text"
            className={ui.input}
            maxLength={OPERATION_LIMITS.referenceMaxLength}
            value={reference}
            disabled={pending}
            placeholder={i18n.t('ops.ref.placeholder')}
            onChange={(e) => setReference(e.target.value)}
            data-testid="settle-ref"
          />
          <FieldError message={refError} />
        </div>
        <div className={ui.inlineActions}>
          <button
            type="submit"
            className={`${ui.button} ${styles.touchBtn} ${ui.primary}`}
            disabled={pending}
            data-testid="settle-submit"
          >
            {pending ? i18n.t('ops.ticket.working') : i18n.t('ops.inbox.settleSubmit')}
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
