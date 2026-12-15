'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { useActionLock } from '../../lib/action-lock';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import type { PaymentAccountDto, PaymentAccountSummaryDto } from '../../lib/payment-types';
import { RequestGate } from '../../lib/request-gate';
import { ErrorBanner, SuccessBanner } from '../Feedback';
import styles from '../operations/Operations.module.css';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { isTryAgain, readAccount, saveWithOneRetry } from './payment-account-save';
import { PaymentAccountForm, type SavePaymentAccountInput } from './PaymentAccountForm';
import { PaymentAccountStatusCard } from './PaymentAccountStatusCard';

export function PaymentAccountView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canConfigure = hasPermission('payments.configure');
  const [summary, setSummary] = useState<PaymentAccountSummaryDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(undefined);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const gateRef = useRef(new RequestGate());
  const lock = useActionLock();

  const loadAccount = useCallback(async () => {
    if (!canConfigure) return;
    const gate = gateRef.current;
    gate.reset();
    const ticket = gate.start();
    setLoading(true);
    const res = await gate.run(ticket, (signal) =>
      apiRequest<PaymentAccountSummaryDto>('/payment-account', { signal }),
    );
    if (res.status === 'stale') return;
    if (res.status === 'ok') {
      setSummary(res.value.data);
      setLoadError(undefined);
    } else {
      setLoadError(res.error);
    }
    setLoading(false);
  }, [canConfigure]);

  useEffect(() => {
    void loadAccount();
    const gate = gateRef.current;
    return () => gate.reset();
  }, [loadAccount]);

  // The secret lives only in this call (the form clears its field on submit). A lost race between
  // two writes (409 TRY_AGAIN) is retried once, after rereading the account for its version.
  const handleSave = (input: SavePaymentAccountInput) =>
    lock
      .run('save-account', async () => {
        setActionError(undefined);
        setNotice(null);
        setSuccess(null);
        const put = (active: PaymentAccountDto | null) =>
          apiRequest<PaymentAccountDto>('/payment-account', {
            method: 'PUT',
            ...(active ? { ifMatch: active.version } : {}),
            body: {
              provider: input.provider,
              mode: input.mode,
              credential: { merchantId: input.merchantId, secret: input.secret },
            },
          });
        try {
          await saveWithOneRetry(put, summary?.account ?? null, readAccount);
          setSuccess(i18n.t('payAccount.saved'));
          await loadAccount();
        } catch (err) {
          if (isTryAgain(err) || (err instanceof AdminApiError && err.status === 412)) {
            setNotice(i18n.t('payAccount.tryAgain'));
            await loadAccount();
          } else {
            setActionError(err);
          }
        }
      })
      .then(() => undefined);

  const handleDisable = () =>
    lock
      .run('disable-account', async () => {
        const active = summary?.account;
        if (!active) return;
        setActionError(undefined);
        setNotice(null);
        setSuccess(null);
        try {
          await apiRequest<PaymentAccountDto>('/payment-account/disable', {
            method: 'POST',
            ifMatch: active.version,
          });
          setSuccess(i18n.t('payAccount.disabled'));
          await loadAccount();
        } catch (err) {
          if (err instanceof AdminApiError && err.status === 412) {
            setNotice(i18n.t('payAccount.tryAgain'));
            await loadAccount();
          } else {
            setActionError(err);
          }
        }
      })
      .then(() => undefined);

  if (!canConfigure) {
    return (
      <div className={ui.card} data-testid="payment-account-no-permission">
        <h1 className={ui.pageTitle}>{i18n.t('payAccount.title')}</h1>
        <p className={ui.muted}>{i18n.t('payAccount.noPermission')}</p>
      </div>
    );
  }

  const active = summary?.account ?? null;
  const history = summary?.history ?? [];

  return (
    <div className={ui.stack} data-testid="payment-account-page">
      <div className={ui.pageHeader}>
        <h1 className={ui.pageTitle}>{i18n.t('payAccount.title')}</h1>
      </div>
      <ErrorBanner error={actionError ?? loadError} message={notice} />
      {loadError !== undefined && (
        <div>
          <button type="button" className={ui.button} onClick={() => void loadAccount()}>
            {i18n.t('action.reload')}
          </button>
        </div>
      )}
      <SuccessBanner message={success} />

      {loading && !summary ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : (
        <>
          <PaymentAccountStatusCard
            active={active}
            busy={lock.busyId !== null}
            onDisable={handleDisable}
          />
          <PaymentAccountForm busy={lock.busyId !== null} onSave={handleSave} />
          {history.length > 0 && (
            <section className={`${ui.card} ${ui.stack}`} data-testid="payment-account-history">
              <h2 className={ui.sectionTitle}>{i18n.t('payAccount.historyTitle')}</h2>
              <ul className={styles.itemList}>
                {history.map((h) => (
                  <li key={h.id} className={styles.itemTop}>
                    <span>
                      {h.provider} ({h.mode}) · {h.fingerprint} · v
                      {i18n.number(h.credentialVersion)}
                    </span>
                    <span className={ui.muted}>
                      {h.disabledAt ? i18n.dateTime(h.disabledAt) : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
