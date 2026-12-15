'use client';

import { useRef, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { useDialogFocus } from '../../lib/dialog-focus';
import { accountBlockedLabelKey } from '../../lib/payment-helpers';
import type { PaymentAccountDto } from '../../lib/payment-types';
import styles from '../operations/Operations.module.css';
import ui from '../ui.module.css';

export function PaymentAccountStatusCard({
  active,
  busy,
  onDisable,
}: {
  readonly active: PaymentAccountDto | null;
  readonly busy: boolean;
  readonly onDisable: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [confirmDisable, setConfirmDisable] = useState(false);

  return (
    <section className={`${ui.card} ${ui.stack}`} data-testid="payment-account-status">
      <div className={styles.ticketHeader}>
        <h2 className={ui.sectionTitle}>{i18n.t('payAccount.activeTitle')}</h2>
        {active && (
          <span
            className={`${ui.badge} ${active.usable ? ui.badgeOk : ui.badgeWarn}`}
            data-testid="pa-usable-badge"
          >
            {active.usable
              ? i18n.t('payAccount.usable')
              : active.blockedReason
                ? i18n.t(accountBlockedLabelKey(active.blockedReason))
                : i18n.t('payAccount.blocked')}
          </span>
        )}
      </div>
      {!active ? (
        <p className={ui.muted} data-testid="pa-none">
          {i18n.t('payAccount.none')}
        </p>
      ) : (
        <>
          <div className={styles.summaryGrid}>
            <div className={styles.summaryCell}>
              <div className={ui.muted}>{i18n.t('payAccount.field.provider')}</div>
              <strong data-testid="pa-provider">{active.provider}</strong>
            </div>
            <div className={styles.summaryCell}>
              <div className={ui.muted}>{i18n.t('payAccount.field.mode')}</div>
              <strong data-testid="pa-mode">{active.mode}</strong>
            </div>
            <div className={styles.summaryCell}>
              <div className={ui.muted}>{i18n.t('payAccount.field.fingerprint')}</div>
              <strong data-testid="pa-fingerprint">{active.fingerprint}</strong>
            </div>
            <div className={styles.summaryCell}>
              <div className={ui.muted}>{i18n.t('payAccount.field.credentialVersion')}</div>
              <strong data-testid="pa-cred-version">
                v{i18n.number(active.credentialVersion)}
              </strong>
            </div>
          </div>
          {active.hookUrl !== null && (
            <div data-testid="pay-account-hook">
              <div className={ui.muted}>{i18n.t('payAccount.hookUrl')}</div>
              <code className={`${ui.dataText} ${ui.wrapText}`} data-testid="pay-account-hook-url">
                {active.hookUrl}
              </code>
              <p className={ui.muted}>{i18n.t('payAccount.hookUrlHelp')}</p>
            </div>
          )}
          <div className={ui.inlineActions}>
            <span className={ui.muted}>
              {i18n.t('payAccount.field.receivedEvents')}: {i18n.number(active.receivedEvents)}
            </span>
            {active.reconciledThrough && (
              <span className={ui.muted}>
                · {i18n.t('payAccount.field.reconciledThrough')}:{' '}
                {i18n.dateTime(active.reconciledThrough)}
              </span>
            )}
          </div>
          <div>
            <button
              type="button"
              className={`${ui.button} ${ui.danger}`}
              disabled={busy}
              onClick={() => setConfirmDisable(true)}
              data-testid="pa-disable-btn"
            >
              {i18n.t('payAccount.disableBtn')}
            </button>
          </div>
          {confirmDisable && (
            <DisableAccountDialog
              busy={busy}
              onConfirm={() => void onDisable().then(() => setConfirmDisable(false))}
              onCancel={() => setConfirmDisable(false)}
            />
          )}
        </>
      )}
    </section>
  );
}

function DisableAccountDialog({
  busy,
  onConfirm,
  onCancel,
}: {
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(boxRef, { pending: busy, onEscape: onCancel, initialRef: cancelRef });
  return (
    <div
      ref={boxRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="disable-account-title"
      tabIndex={-1}
      className={styles.dialogBox}
      data-testid="disable-account-dialog"
    >
      <strong id="disable-account-title">{i18n.t('payAccount.disableTitle')}</strong>
      <p>{i18n.t('payAccount.disableBody')}</p>
      <div className={ui.inlineActions}>
        <button
          type="button"
          className={`${ui.button} ${ui.danger}`}
          disabled={busy}
          onClick={onConfirm}
          data-testid="pa-disable-confirm-btn"
        >
          {i18n.t('payAccount.disableConfirm')}
        </button>
        <button
          ref={cancelRef}
          type="button"
          className={ui.button}
          disabled={busy}
          onClick={onCancel}
        >
          {i18n.t('action.cancel')}
        </button>
      </div>
    </div>
  );
}
