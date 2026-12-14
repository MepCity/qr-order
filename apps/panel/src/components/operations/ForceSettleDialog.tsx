'use client';

import type { Currency } from '@qr/domain';
import { useRef } from 'react';
import { useI18n } from '../../i18n/context';
import { useDialogFocus } from '../../lib/dialog-focus';
import ui from '../ui.module.css';
import styles from './Operations.module.css';

/**
 * Confirms a manual settlement while an online payment is under way. Names exactly what will be
 * recorded: the amount, the round and the point.
 */
export function ForceSettleDialog({
  returnFocusId,
  pointLabel,
  roundNumber,
  amountMinor,
  currency,
  pending,
  onConfirm,
  onCancel,
}: {
  /** The control focus goes back to (the round's settle button): the dialog follows an answer. */
  readonly returnFocusId: string;
  readonly pointLabel: string;
  readonly roundNumber: number | null;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(boxRef, { pending, onEscape: onCancel, initialRef: cancelRef, returnFocusId });
  const round =
    roundNumber !== null
      ? i18n.t('ops.ticket.round', { number: roundNumber })
      : i18n.t('ops.ticket.roundNoNumber');

  return (
    <div
      ref={boxRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-settle-title"
      aria-describedby="force-settle-target"
      tabIndex={-1}
      className={styles.dialogBox}
      data-testid="force-settle-dialog"
    >
      <strong id="force-settle-title">{i18n.t('ops.checks.forceSettleTitle')}</strong>
      <p id="force-settle-target" data-testid="force-settle-target">
        {i18n.t('ops.checks.forceSettleTarget', {
          amount: i18n.money(amountMinor, currency),
          round,
          point: pointLabel,
        })}
      </p>
      <p className={ui.muted}>{i18n.t('ops.checks.forceSettleBody')}</p>
      <div className={ui.inlineActions}>
        <button
          type="button"
          className={`${ui.button} ${ui.danger} ${styles.touchBtn}`}
          disabled={pending}
          onClick={onConfirm}
          data-testid="force-settle-confirm-btn"
        >
          {pending ? i18n.t('ops.ticket.working') : i18n.t('ops.checks.forceSettleConfirm')}
        </button>
        <button
          ref={cancelRef}
          type="button"
          className={`${ui.button} ${styles.touchBtn}`}
          disabled={pending}
          onClick={onCancel}
          data-testid="force-settle-cancel-btn"
        >
          {i18n.t('action.cancel')}
        </button>
      </div>
    </div>
  );
}
